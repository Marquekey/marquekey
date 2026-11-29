package marquekey

import (
	"context"
	"errors"
	"log"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"marquekey.com/go/format"
)

const (
	refreshBackoffSeconds   = 60
	heartbeatRetrySeconds   = 60
	revocationsRetrySeconds = 60
	reactivationMinSeconds  = 60
	warningDevRootInUse     = "dev_root_in_use"
	warningDevRootIgnored   = "dev_root_ignored"
	warningClockSkew        = "clock_skew"
)

var developerWarning = func(code string) {
	log.Printf("marquekey: %s", code)
}

type UpdateFile struct {
	Path   string
	Size   int64
	SHA256 string
}

type Update struct {
	Release   string
	Name      string
	Channel   string
	Version   string
	Published time.Time
	Files     []UpdateFile
}

type view struct {
	accepted     *accepted
	failure      string
	paused       bool
	serverStatus string
	serverReason string
	links        string
	branding     string
}

func (v *view) state(now int64) (State, ErrorCode) {
	if v.accepted == nil {
		return StateUnlicensed, ErrorCode(v.failure)
	}
	state, reason := stateAt(v.accepted, now)
	if v.paused && state != StateExpired {
		return StatePaused, CodeTakeoverRequired
	}
	return state, reason
}

func (v *view) isUsable(now int64) bool {
	state, _ := v.state(now)
	return state == StateValid || state == StateGrace || state == StatePaused
}

type backoff struct {
	until int64
	err   error
}

type polledCheckIn struct {
	err error
}

type sentCheckIn struct {
	kind      string
	epoch     int64
	bundle    string
	isRelayed bool
}

type core struct {
	settings         *settings
	identity         identity
	store            *stateStore
	client           *instanceClient
	onWarning        func(code string)
	current          atomic.Pointer[view]
	mu               sync.Mutex
	accepted         *accepted
	failure          string
	revocationsDueAt int64
	linksDueAt       int64
	backoff          *backoff
	release          *acceptedRelease
	usageMu          sync.Mutex
	usage            map[string]int64
	warnMu           sync.Mutex
	warned           map[string]bool
	listenersMu      sync.Mutex
	listeners        map[int]func(next *License)
	nextListener     int
	snapshot         string
	timerMu          sync.Mutex
	timer            *time.Timer
	isClosed         bool
	isReleased       bool
	unsubscribe      func()
	background       context.Context
	cancel           context.CancelFunc
}

type License struct {
	core   *core
	frozen *view
}

func Load(ctx context.Context, cfg Config) (*License, error) {
	s, err := settingsOf(cfg)
	if err != nil {
		return nil, err
	}
	stored, err := storedOrCreated(ctx, s.storage, s.product)
	if err != nil {
		return nil, err
	}
	saved, err := decodeState(stored.Data, s.product)
	if err != nil {
		return nil, err
	}
	instance, err := openIdentity(saved.Identity)
	if err != nil {
		return nil, err
	}
	c := &core{
		settings:  s,
		identity:  instance,
		onWarning: developerWarning,
		usage:     map[string]int64{},
		warned:    map[string]bool{},
		listeners: map[int]func(next *License){},
	}
	c.store = &stateStore{storage: s.storage, product: s.product, identityX: saved.Identity.X, saved: saved, stored: stored}
	c.store.onRebase = func() error {
		_, err := c.accept()
		return err
	}
	c.client = &instanceClient{settings: s, identity: instance, onSkew: func() { c.warn(warningClockSkew) }}
	c.client.onRequest = func(ctx context.Context, fingerprint string) error {
		return c.commit(ctx, func(saved *savedState) (*savedState, error) { return withRequest(saved, fingerprint, ""), nil })
	}
	c.client.onRelay = func(ctx context.Context, server string, isRelay bool) error {
		return c.commit(ctx, func(saved *savedState) (*savedState, error) { return withRelay(saved, server, isRelay), nil })
	}
	c.background, c.cancel = context.WithCancel(context.Background())
	if s.devRootIgnored {
		c.warn(warningDevRootIgnored)
	}
	var at int64
	var hasBundle bool
	err = c.serial(func() error {
		if err := c.adopt(ctx); err != nil {
			return err
		}
		at, hasBundle = c.renewalAt(), c.hasWork()
		return nil
	})
	if err != nil {
		return nil, err
	}
	c.snapshot = c.snapshotOf(c.current.Load())
	if watched, ok := s.storage.(SubscribingStorage); ok {
		c.unsubscribe = watched.Subscribe(func() { go c.onStored() })
	}
	c.schedule(at, hasBundle)
	return &License{core: c}, nil
}

func (c *core) onStored() {
	c.timerMu.Lock()
	isClosed := c.isClosed
	c.timerMu.Unlock()
	if !isClosed {
		_ = c.run(func() error { return c.catchUp(c.background) })
	}
}

func (c *core) catchUp(ctx context.Context) error {
	stored, err := c.store.storage.Read(ctx)
	if err != nil {
		return storageFailure(err)
	}
	if isSameRecord(stored, c.store.stored) {
		return nil
	}
	return c.store.rebase(stored)
}

func (c *core) reload(ctx context.Context) error {
	stored, err := c.store.storage.Read(ctx)
	if err != nil {
		return storageFailure(err)
	}
	if !isSameRecord(stored, c.store.stored) {
		if err := c.store.rebase(stored); err != nil {
			return err
		}
	}
	return c.adopt(ctx)
}

func (l *License) view() *view {
	switch {
	case l.frozen != nil:
		return l.frozen
	case l.core == nil:
		return &view{}
	}
	return l.core.current.Load()
}

func (l *License) now() int64 {
	if l.core == nil {
		return time.Now().Unix()
	}
	return l.core.now()
}

func (l *License) do(task func(c *core) error) error {
	if l.core == nil {
		return invalidConfig("License", nil)
	}
	return l.core.run(func() error { return task(l.core) })
}

func (l *License) State() State {
	state, _ := l.view().state(l.now())
	return state
}

func (l *License) Reason() string {
	_, reason := l.view().state(l.now())
	return string(reason)
}

func (l *License) ServerStatus() string {
	return l.view().serverStatus
}

func (l *License) ServerReason() string {
	return l.view().serverReason
}

func (l *License) Has(feature Feature) bool {
	current := l.view()
	return current.isUsable(l.now()) && slices.Contains(current.accepted.features, feature)
}

func (l *License) Limit(key LimitKey) (int64, bool) {
	current := l.view()
	if !current.isUsable(l.now()) {
		return 0, true
	}
	value, ok := current.accepted.limits[key]
	return value, ok
}

func (l *License) Require(feature Feature) error {
	if l.Has(feature) {
		return nil
	}
	return &FeatureNotLicensedError{Code: CodeFeatureNotLicensed, Feature: feature, UpgradeURL: l.UpgradeURL(feature)}
}

func (l *License) Metadata(v any) error {
	current := l.view()
	if current.accepted == nil || len(current.accepted.claims.Meta) == 0 {
		return nil
	}
	return decodeMetadata(current.accepted.claims.Meta, v)
}

func (l *License) UpgradeURL(feature Feature) string {
	if l.core == nil {
		return ""
	}
	current := l.view()
	return upgradeLinkFor(linksOf(current.links), brandingSalesContact(current.branding), feature, l.core.settings.upgradeURL)
}

func (l *License) OnChange(cb func(next *License)) (cancel func()) {
	c := l.core
	if c == nil {
		return func() {}
	}
	c.listenersMu.Lock()
	defer c.listenersMu.Unlock()
	id := c.nextListener
	c.nextListener++
	c.listeners[id] = cb
	return func() {
		c.listenersMu.Lock()
		defer c.listenersMu.Unlock()
		delete(c.listeners, id)
	}
}

func (l *License) Refresh(ctx context.Context, reason string) error {
	return l.do(func(c *core) error { return c.refresh(ctx) })
}

func (l *License) Reload(ctx context.Context) error {
	return l.do(func(c *core) error { return c.reload(ctx) })
}

func (l *License) SetServer(ctx context.Context, url string) error {
	server := ""
	if url != "" {
		trimmed, err := serverURLOf(url, "Server")
		if err != nil {
			return err
		}
		server = trimmed
	}
	return l.do(func(c *core) error {
		return c.commit(ctx, func(saved *savedState) (*savedState, error) {
			next := saved.clone()
			next.Server = server
			return next, nil
		})
	})
}

func (l *License) Activate(ctx context.Context, key string) error {
	return l.do(func(c *core) error { return c.activate(ctx, key) })
}

func (l *License) Deactivate(ctx context.Context) error {
	return l.do(func(c *core) error { return c.deactivate(ctx) })
}

func (l *License) ReportUsage(counters map[LimitKey]int64) {
	c := l.core
	if c == nil {
		return
	}
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	addUsage(c.usage, counters)
}

type OfflineOptions struct {
	Key      string
	Takeover bool
	QR       bool
}

func (l *License) OfflineRequest(kind string, opts ...OfflineOptions) (string, error) {
	var options OfflineOptions
	for _, opt := range opts {
		options = opt
	}
	var text string
	err := l.do(func(c *core) error {
		created, err := c.offlineRequest(context.Background(), kind, options)
		text = created
		return err
	})
	return text, err
}

func (l *License) InstallBundle(text string) error {
	return l.do(func(c *core) error { return c.installBundle(context.Background(), text) })
}

func (l *License) MarkRestored(ctx context.Context) error {
	return l.do(func(c *core) error {
		return c.commit(ctx, func(saved *savedState) (*savedState, error) {
			if saved.Paused {
				return nil, nil
			}
			next := saved.clone()
			next.Epoch, next.Paused = saved.Epoch+1, true
			return next, nil
		})
	})
}

func (l *License) ConfirmTakeover(ctx context.Context) error {
	return l.do(func(c *core) error { return c.takeover(ctx) })
}

func (l *License) Close() {
	c := l.core
	if c == nil {
		return
	}
	c.timerMu.Lock()
	c.isClosed = true
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	unsubscribe := c.unsubscribe
	c.unsubscribe = nil
	c.timerMu.Unlock()
	if unsubscribe != nil {
		unsubscribe()
	}
	c.cancel()
	c.listenersMu.Lock()
	clear(c.listeners)
	c.listenersMu.Unlock()
}

func (c *core) now() int64 {
	return c.settings.clock().Unix()
}

func (c *core) liveView() *view {
	saved := c.store.saved
	return &view{
		accepted:     c.accepted,
		failure:      c.failure,
		paused:       saved.Paused,
		serverStatus: saved.ServerStatus,
		serverReason: saved.ServerReason,
		links:        saved.Links,
		branding:     saved.Branding,
	}
}

func (c *core) isUsable() bool {
	return c.liveView().isUsable(c.now())
}

func (c *core) serial(task func() error) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	defer func() { c.current.Store(c.liveView()) }()
	return task()
}

func (c *core) renewalAt() int64 {
	if c.store.saved.RenewAfter != 0 {
		return c.store.saved.RenewAfter
	}
	return c.now()
}

func (c *core) run(task func() error) error {
	var at int64
	var hasBundle bool
	err := c.serial(func() error {
		err := task()
		at, hasBundle = c.renewalAt(), c.hasWork()
		return err
	})
	c.notify()
	c.schedule(at, hasBundle)
	return err
}

func (c *core) warn(code string) {
	c.warnMu.Lock()
	isNew := !c.warned[code]
	c.warned[code] = true
	c.warnMu.Unlock()
	if isNew {
		c.onWarning(code)
	}
}

func (c *core) warnAll(codes []format.Warning) {
	for _, code := range codes {
		c.warn(string(code))
	}
}

func (c *core) snapshotOf(current *view) string {
	state, reason := current.state(c.now())
	jti := ""
	if current.accepted != nil {
		jti = current.accepted.claims.Jti
	}
	return strings.Join([]string{string(state), string(reason), current.serverStatus, current.serverReason, jti}, "|")
}

func (c *core) notify() {
	current := c.current.Load()
	snapshot := c.snapshotOf(current)
	c.listenersMu.Lock()
	if snapshot == c.snapshot {
		c.listenersMu.Unlock()
		return
	}
	c.snapshot = snapshot
	listeners := slices.Collect(maps.Values(c.listeners))
	c.listenersMu.Unlock()
	for _, listener := range listeners {
		listener(&License{core: c, frozen: current})
	}
}

func (c *core) schedule(at int64, hasBundle bool) {
	c.timerMu.Lock()
	defer c.timerMu.Unlock()
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	if c.isClosed || !c.settings.autoRefresh || !hasBundle || len(c.settings.roots) == 0 {
		return
	}
	delay := time.Duration(max(0, at*1000-c.settings.clock().UnixMilli())) * time.Millisecond
	c.timer = time.AfterFunc(delay, c.tick)
}

func (c *core) tick() {
	ctx := c.background
	var next int64
	var hasBundle bool
	retryAt := c.now() + heartbeatRetrySeconds
	_ = c.serial(func() error {
		check, err := c.heartbeat(ctx)
		var leaseAt int64
		if err == nil {
			leaseAt, err = c.keepLease(ctx, check, false)
		}
		saved := c.store.saved
		switch {
		case err == nil && leaseAt != 0:
			next = max(leaseAt, retryAt)
		case err == nil || hasCode(err, CodeTakeoverRequired):
			next = max(saved.RenewAfter, retryAt)
		case hasCode(err, codeActivationNotFound):
			next = max(saved.ReactivateAfter, retryAt)
		default:
			next = retryAt
		}
		hasBundle = c.hasWork()
		return nil
	})
	c.notify()
	c.schedule(next, hasBundle)
}

func (c *core) heartbeat(ctx context.Context) (*checkIn, error) {
	c.pollRevocationsWhenDue(ctx)
	c.refreshLinksWhenDue(ctx)
	if err := c.settlePendingDeactivations(ctx); err != nil {
		return nil, err
	}
	check, err := c.checkIn(ctx, routeHeartbeat)
	if err != nil || check == nil || check.serverStatus == serverStatusRevoked {
		return check, err
	}
	if !check.changed && check.reason != requestExpiredReason {
		return check, nil
	}
	return c.checkIn(ctx, routeRefresh)
}

func (c *core) destination(src string) destination {
	dest := destination{src: src, timeout: c.settings.timeout}
	if c.accepted != nil {
		dest.graceUntil = c.accepted.graceUntil
	}
	return dest
}

func (c *core) commit(ctx context.Context, next build) error {
	return c.store.commit(ctx, next)
}

func (c *core) verify(bundle string, saved *savedState, installed bool, fromFile bool) (*verified, error) {
	document, err := verifyDocument(bundle, c.settings, c.identity.jkt, verifyInput{
		state:     saved.formatState(),
		now:       c.now(),
		installed: installed,
		fromFile:  fromFile,
	})
	if err != nil {
		return nil, err
	}
	c.warnAll(document.warnings)
	if document.claims.Mod == format.ModeDev {
		c.warn(warningDevRootInUse)
	}
	return document, nil
}

func (c *core) assertNotExpired(document *verified) error {
	if !document.isExpired {
		return nil
	}
	_, reason := stateAt(&document.accepted, c.now())
	if reason == "" {
		reason = CodeLicenseExpired
	}
	return sdkError(reason, map[string]string{"date": isoOf(document.claims.Exp)}, 0)
}

func (c *core) requireRoots() error {
	if len(c.settings.roots) == 0 {
		return invalidConfig("PublicKeys", nil)
	}
	return nil
}

func (c *core) accept() (*verified, error) {
	saved := c.store.saved
	if saved.Bundle == "" || len(c.settings.roots) == 0 {
		c.accepted, c.failure = nil, ""
		return nil, nil
	}
	document, err := c.verify(saved.Bundle, saved, true, false)
	var known *Error
	switch {
	case err == nil:
		c.accepted, c.failure = &document.accepted, ""
		return document, nil
	case !errors.As(err, &known) || known.Code == CodeInvalidConfig:
		return nil, err
	}
	c.accepted, c.failure = nil, string(known.Code)
	return nil, nil
}

func (c *core) adopt(ctx context.Context) error {
	before := c.store.saved
	document, err := c.accept()
	if err != nil || document == nil {
		return err
	}
	candidate := before.clone()
	candidate.remember(document.state)
	if sameMemory(candidate, before) {
		return nil
	}
	return c.commit(ctx, func(saved *savedState) (*savedState, error) {
		if saved != before {
			return nil, nil
		}
		return candidate, nil
	})
}

func (c *core) renewal(next *savedState, renewAfter int64) {
	next.RenewAfter, next.RenewSeconds = renewAfter, max(0, renewAfter-c.now())
}

func (c *core) installationServer() string {
	if c.store.saved.Server != "" {
		return c.store.saved.Server
	}
	return c.settings.server
}

func (c *core) requestActivation(ctx context.Context, input activationInput) (activated, error) {
	server := c.installationServer()
	if server == "" {
		return activated{}, invalidConfig("Server", nil)
	}
	return c.client.activate(ctx, server, input, c.destination(server))
}

func (c *core) installActivation(ctx context.Context, answer activated, lkh string, epoch int64) error {
	previous := c.accepted
	err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
		document, err := c.verify(answer.bundle, saved, false, false)
		if err != nil {
			return nil, err
		}
		if err := c.assertNotExpired(document); err != nil {
			return nil, err
		}
		next := saved.withoutDocument().withDocumentLease(document.claims.Grace, leaseKindLease)
		next.remember(document.state)
		c.renewal(next, answer.renewAfter)
		next.Epoch, next.Lkh, next.ActivationID = epoch, lkh, answer.activationID
		next.Bundle, next.ServerStatus = answer.bundle, serverStatusActive
		return withPending(next, previous, document.claims.Sub, saved.Epoch), nil
	})
	if err != nil {
		return err
	}
	if err := c.adopt(ctx); err != nil {
		return err
	}
	c.refreshLinksWhenDue(ctx)
	return c.settlePendingDeactivations(ctx)
}

func (c *core) activate(ctx context.Context, key string) error {
	if err := c.requireRoots(); err != nil {
		return err
	}
	lkh, err := keyHashOf(key)
	if err != nil {
		return err
	}
	if c.store.saved.Lkh == lkh && c.isUsable() {
		return nil
	}
	epoch := c.store.saved.Epoch
	answer, err := c.requestActivation(ctx, activationInput{lkh: lkh, epoch: epoch})
	if err != nil {
		return err
	}
	return c.installActivation(ctx, answer, lkh, epoch)
}

func isSuperseded(saved *savedState) bool {
	return saved.ServerStatus == serverStatusRevoked && saved.ServerReason == serverReasonSuperseded
}

func (c *core) takeoverEpoch(ctx context.Context) (int64, error) {
	err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
		if !isSuperseded(saved) {
			return nil, nil
		}
		next := saved.clone()
		next.Epoch, next.ServerEpoch = max(saved.Epoch, saved.ServerEpoch)+1, 0
		return next, nil
	})
	return c.store.saved.Epoch, err
}

func (c *core) takeover(ctx context.Context) error {
	if err := c.requireRoots(); err != nil {
		return err
	}
	lkh := c.store.saved.Lkh
	if lkh == "" {
		return sdkError(CodeInvalidLicenseKey, nil, 0)
	}
	epoch, err := c.takeoverEpoch(ctx)
	if err != nil {
		return err
	}
	answer, err := c.requestActivation(ctx, activationInput{lkh: lkh, epoch: epoch, takeover: true})
	if err != nil {
		if !hasCode(err, codeEpochConflict) {
			return err
		}
		plain, retryErr := c.requestActivation(ctx, activationInput{lkh: lkh, epoch: epoch})
		if retryErr != nil {
			return asTakeoverRequired(err)
		}
		answer = plain
	}
	return c.installActivation(ctx, answer, lkh, epoch)
}

func (c *core) relay() string {
	return relayOf(c.store.saved, c.settings.server)
}

func (c *core) signedPost(ctx context.Context, target signedTarget, route string, body map[string]any) (reply, error) {
	relay := c.relay()
	if relay == "" {
		return c.client.signedPost(ctx, target, route, body, c.destination(target.Src))
	}
	if isRelayRoute(route) {
		usage, _ := body["usage"].(map[string]int64)
		return c.client.relayPost(ctx, relay, target, route, usage, c.destination(relay))
	}
	target.Src = relay
	return c.client.signedPost(ctx, target, route, body, c.destination(relay))
}

func (c *core) takeUsage() map[string]int64 {
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	usage := c.usage
	c.usage = map[string]int64{}
	return usage
}

func (c *core) keepUsage(usage map[string]int64) {
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	kept := maps.Clone(usage)
	addUsage(kept, c.usage)
	c.usage = kept
}

func (c *core) checkIn(ctx context.Context, kind string) (*checkIn, error) {
	document := c.accepted
	if document == nil {
		return nil, nil
	}
	isRelayed := c.relay() != ""
	sent := sentCheckIn{kind: kind, epoch: c.store.saved.Epoch, bundle: c.store.saved.Bundle, isRelayed: isRelayed}
	usage := c.takeUsage()
	body := map[string]any{}
	if c.settings.version != "" {
		body["version"] = c.settings.version
	}
	if kind == routeHeartbeat || len(usage) > 0 {
		body["usage"] = usage
	}
	answer, err := c.signedPost(ctx, targetOf(document, sent.epoch), kind, body)
	if err != nil {
		c.keepUsage(usage)
		return nil, err
	}
	if answer.status == 200 {
		if isRelayed {
			c.keepUsage(usage)
		}
		check, err := readCheckIn(answer, kind)
		if err != nil {
			return nil, err
		}
		return &check, c.applyCheckIn(ctx, check, sent)
	}
	if answer.status == 429 || answer.status == 404 || answer.status >= 500 {
		c.keepUsage(usage)
	}
	rejected := rejection(answer)
	if hasCode(rejected, codeActivationNotFound) {
		return nil, c.reactivate(ctx, rejected)
	}
	return nil, rejected
}

func (c *core) reactivate(ctx context.Context, notFound error) error {
	saved := c.store.saved
	now := c.now()
	if saved.Lkh == "" || now < saved.ReactivateAfter {
		return notFound
	}
	lkh, epoch := saved.Lkh, saved.Epoch
	next := now + max(saved.RenewSeconds, reactivationMinSeconds)
	err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
		updated := saved.clone()
		updated.ReactivateAfter = next
		return updated, nil
	})
	if err != nil {
		return err
	}
	answer, err := c.requestActivation(ctx, activationInput{lkh: lkh, epoch: epoch})
	if err != nil {
		return err
	}
	return c.installActivation(ctx, answer, lkh, epoch)
}

func (c *core) applyCheckIn(ctx context.Context, check checkIn, sent sentCheckIn) error {
	var failure error
	isApplied := false
	err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
		failure = nil
		isApplied = saved.Epoch == sent.epoch && saved.Bundle == sent.bundle
		if !isApplied {
			return nil, nil
		}
		next := saved.clone()
		c.renewal(next, check.renewAfter)
		next.ServerStatus, next.ServerReason, next.ServerEpoch = check.serverStatus, check.reason, check.serverEpoch
		if !sent.isRelayed && check.confirmsEpoch() {
			next.Paused = false
		}
		if check.revocation != "" {
			merged, err := mergeRevocations([]string{check.revocation}, c.settings, next.Revocations)
			if err != nil {
				return nil, err
			}
			c.warnAll(merged.warnings)
			isDeferred := sent.kind == routeHeartbeat && check.changed && c.accepted != nil && slices.Contains(merged.revoked, c.accepted.issuerSub)
			if !isDeferred {
				next.Revocations = merged.revocations
			}
		}
		if check.serverStatus == serverStatusRevoked {
			kept := next.withoutDocument()
			kept.Lkh, kept.ServerStatus, kept.ServerReason, kept.ServerEpoch = next.Lkh, next.ServerStatus, next.ServerReason, next.ServerEpoch
			return kept, nil
		}
		if check.bundle != "" && check.bundle != next.Bundle {
			document, err := c.verify(check.bundle, next, false, false)
			switch {
			case err != nil:
				failure = err
			case !document.isExpired:
				next.Bundle = check.bundle
				next.remember(document.state)
			}
		}
		return next, nil
	})
	if err != nil || !isApplied {
		return err
	}
	if err := c.adopt(ctx); err != nil {
		return err
	}
	if failure != nil {
		return failure
	}
	if check.reason == serverReasonEpochConflict {
		return sdkError(CodeTakeoverRequired, nil, 0)
	}
	return nil
}

func (c *core) deactivate(ctx context.Context) error {
	document := c.accepted
	if document == nil {
		return nil
	}
	if c.relay() != "" {
		err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
			return withPending(saved.withoutDocument(), document, "", saved.Epoch), nil
		})
		if err != nil {
			return err
		}
		c.accepted, c.failure = nil, ""
		return c.settlePendingDeactivations(ctx)
	}
	answer, err := c.signedPost(ctx, targetOf(document, c.store.saved.Epoch), routeDeactivate, map[string]any{})
	if err != nil {
		return err
	}
	if answer.status != 200 {
		return rejection(answer)
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) { return saved.withoutDocument(), nil })
	if err != nil {
		return err
	}
	c.accepted, c.failure = nil, ""
	return nil
}

func (c *core) settlePendingDeactivations(ctx context.Context) error {
	for _, pending := range slices.Clone(c.store.saved.PendingDeactivation) {
		answer, err := c.signedPost(ctx, pending, routeDeactivate, map[string]any{})
		if err != nil || answer.status != 200 && answer.status != 404 {
			continue
		}
		sub := pending.Sub
		err = c.commit(ctx, func(saved *savedState) (*savedState, error) { return withoutPending(saved, sub), nil })
		if err != nil {
			return err
		}
	}
	return nil
}

func (c *core) offlineTarget(kind string) *signedTarget {
	saved := c.store.saved
	if c.accepted != nil {
		target := targetOf(c.accepted, saved.Epoch)
		return &target
	}
	if kind == offlineDeactivation && len(saved.PendingDeactivation) > 0 {
		target := saved.PendingDeactivation[0]
		return &target
	}
	return nil
}

func (c *core) offlineLkh(key string) (string, error) {
	if key != "" {
		return keyHashOf(key)
	}
	if c.store.saved.Lkh == "" {
		return "", sdkError(CodeInvalidLicenseKey, nil, 0)
	}
	return c.store.saved.Lkh, nil
}

func (c *core) offlineRequest(ctx context.Context, kind string, options OfflineOptions) (string, error) {
	if err := c.requireRoots(); err != nil {
		return "", err
	}
	takeover := options.Takeover && kind != offlineDeactivation
	lkh := ""
	if kind == offlineActivation {
		known, err := c.offlineLkh(options.Key)
		if err != nil {
			return "", err
		}
		lkh = known
	}
	epoch := c.store.saved.Epoch
	if takeover {
		next, err := c.takeoverEpoch(ctx)
		if err != nil {
			return "", err
		}
		epoch = next
	}
	c.usageMu.Lock()
	usage := maps.Clone(c.usage)
	c.usageMu.Unlock()
	target := c.offlineTarget(kind)
	isCurrentDeactivation := kind == offlineDeactivation && c.accepted != nil
	created, err := createOfflineRequest(offlineInput{
		kind:     kind,
		isQR:     options.QR,
		takeover: takeover,
		key:      format.CreateRequestInput{Key: c.identity.key, Product: c.settings.product, Now: c.client.signingTime()},
		mode:     c.settings.mode,
		usage:    usage,
		version:  c.settings.version,
		lkh:      lkh,
		epoch:    epoch,
		target:   target,
	})
	var known *Error
	var formatErr *format.Error
	switch {
	case err != nil && errors.As(err, &formatErr) && options.QR && formatErr.Code == format.ErrTooLarge:
		return "", invalidConfig("QR", err)
	case err != nil && errors.As(err, &formatErr) && len(usage) > 0:
		return "", invalidConfig("ReportUsage", err)
	case err != nil && errors.As(err, &formatErr):
		return "", invalidConfig("Storage", err)
	case err != nil && !errors.As(err, &known):
		return "", invalidConfig("kind", err)
	}
	if err != nil {
		return "", err
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := withRequest(saved, created.Fingerprint, lkh)
		switch {
		case kind != offlineDeactivation:
			return next, nil
		case isCurrentDeactivation:
			return next.withoutDocument(), nil
		}
		return withoutPending(next, target.Sub), nil
	})
	if err != nil {
		return "", err
	}
	if isCurrentDeactivation {
		c.accepted, c.failure = nil, ""
	}
	return created.text, nil
}

func (c *core) installBundle(ctx context.Context, text string) error {
	if err := c.requireRoots(); err != nil {
		return err
	}
	if c.accepted != nil && strings.TrimSpace(text) == strings.TrimSpace(c.store.saved.Bundle) {
		return nil
	}
	previous := c.accepted
	err := c.commit(ctx, func(saved *savedState) (*savedState, error) {
		document, err := c.verify(text, saved, false, true)
		if err != nil {
			return nil, err
		}
		if err := c.assertNotExpired(document); err != nil {
			return nil, err
		}
		return withInstalledFile(saved, document, text, previous).withDocumentLease(document.claims.Grace, leaseKindBorrow), nil
	})
	if err != nil {
		return err
	}
	return c.adopt(ctx)
}

func (c *core) serverTarget() string {
	if relay := c.relay(); relay != "" {
		return relay
	}
	if c.settings.server != "" {
		return c.settings.server
	}
	if c.accepted == nil || c.accepted.issuerRevoked {
		return ""
	}
	return c.accepted.claims.Src
}

func (c *core) pollRevocations(ctx context.Context) (*polledCheckIn, error) {
	document := c.accepted
	target := c.serverTarget()
	if target == "" {
		return nil, nil
	}
	fetched, err := fetchRevocations(ctx, c.settings, c.destination(target), c.store.saved.Revocations)
	if err != nil || fetched == nil {
		return nil, err
	}
	c.warnAll(fetched.warnings)
	if maps.Equal(fetched.revocations, c.store.saved.Revocations) {
		return nil, nil
	}
	var polled *polledCheckIn
	if document != nil && slices.Contains(fetched.revoked, document.issuerSub) {
		_, err := c.checkIn(ctx, routeRefresh)
		polled = &polledCheckIn{err: err}
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := saved.clone()
		next.Revocations = newestPerRoot(saved.Revocations, fetched.revocations)
		return next, nil
	})
	if err != nil {
		return nil, err
	}
	return polled, c.adopt(ctx)
}

func (c *core) pollRevocationsWhenDue(ctx context.Context) *polledCheckIn {
	if c.now() < c.revocationsDueAt {
		return nil
	}
	polled, err := c.pollRevocations(ctx)
	if err != nil {
		polled = nil
	}
	c.revocationsDueAt = max(c.store.saved.RenewAfter, c.now()+revocationsRetrySeconds)
	return polled
}

func (c *core) refresh(ctx context.Context) error {
	if len(c.settings.roots) == 0 {
		return nil
	}
	if c.backoff != nil && c.now() < c.backoff.until {
		return c.backoff.err
	}
	polled := c.pollRevocationsWhenDue(ctx)
	c.refreshLinksWhenDue(ctx)
	if err := c.settlePendingDeactivations(ctx); err != nil {
		return err
	}
	var err error
	switch {
	case polled == nil:
		var check *checkIn
		if check, err = c.checkIn(ctx, routeRefresh); err == nil {
			_, err = c.keepLease(ctx, check, true)
		}
	case polled.err != nil:
		err = polled.err
	}
	switch {
	case err == nil:
		c.backoff = nil
	case isTransient(err):
		c.backoff = &backoff{until: c.now() + refreshBackoffSeconds, err: err}
	}
	return err
}

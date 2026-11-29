package marquekey

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"time"

	"marquekey.com/go/format"
)

const (
	artifactsRoute  = "artifacts/"
	downloadSuffix  = "/download"
	temporarySuffix = ".tmp"
	filePermissions = 0o644
	dirPermissions  = 0o755
)

var (
	fileIDPattern  = regexp.MustCompile(`^arf_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	loopbackHosts  = []string{"localhost", "127.0.0.1", "::1"}
	errNotVerified = errors.New("the transfer did not match the manifest")
)

type acceptedRelease struct {
	bundle  string
	fileIDs map[string]string
}

type releaseBody struct {
	manifest string
	fileIDs  map[string]string
}

type verifiedManifest struct {
	claims  format.ArtifactManifestClaims
	expired bool
	reason  format.ExpiredReason
	state   format.State
}

type transferTicket struct {
	url    string
	entry  format.ArtifactFile
	bundle string
	dest   destination
}

func channelToAsk(pinned string, asked string) (string, error) {
	if pinned != "" && asked != "" && asked != pinned {
		return "", invalidConfig("channel", nil)
	}
	if pinned != "" {
		return pinned, nil
	}
	return asked, nil
}

func latestRoute(slug string, channel string) string {
	query := url.Values{"slug": {slug}}
	if channel != "" {
		query.Set("channel", channel)
	}
	return routeLatestArtifact + "?" + query.Encode()
}

func readRelease(answer reply) (releaseBody, error) {
	var body struct {
		Manifest *string `json:"manifest"`
		Files    []struct {
			FileID string `json:"fileId"`
			Path   string `json:"path"`
		} `json:"files"`
	}
	if json.Unmarshal(answer.body, &body) != nil || !isBundle(body.Manifest) || body.Files == nil {
		return releaseBody{}, serverError(answer.status)
	}
	fileIDs := make(map[string]string, len(body.Files))
	for _, file := range body.Files {
		if !fileIDPattern.MatchString(file.FileID) {
			return releaseBody{}, serverError(answer.status)
		}
		fileIDs[file.Path] = file.FileID
	}
	return releaseBody{manifest: *body.Manifest, fileIDs: fileIDs}, nil
}

func isDownloadURL(text string) bool {
	parsed, err := url.Parse(text)
	if err != nil || parsed.Host == "" {
		return false
	}
	return parsed.Scheme == "https" || parsed.Scheme == "http" && slices.Contains(loopbackHosts, parsed.Hostname())
}

func readDownload(answer reply) (string, error) {
	var body struct {
		URL       *string `json:"url"`
		ExpiresAt *string `json:"expiresAt"`
	}
	if json.Unmarshal(answer.body, &body) != nil || body.URL == nil || !isDownloadURL(*body.URL) {
		return "", serverError(answer.status)
	}
	if _, ok := timestampOf(body.ExpiresAt); !ok {
		return "", serverError(answer.status)
	}
	return *body.URL, nil
}

func isStale(err error) bool {
	var failure *Error
	return errors.As(err, &failure) && failure.Code == CodeInvalidDocument && failure.Cause == string(format.ErrStaleDocument)
}

func staleManifest() error {
	return documentFailure(&format.Error{Code: format.ErrStaleDocument})
}

func manifestFailure(manifest *verifiedManifest) error {
	if !manifest.expired {
		return nil
	}
	code, values := CodeArtifactManifestExpired, map[string]string{"date": isoOf(manifest.claims.Exp)}
	if manifest.reason == format.ReasonIssuerRevoked || manifest.reason == format.ReasonClockRollback {
		code = expiredToSDK[manifest.reason]
	}
	return sdkError(code, values, 0)
}

func updateOf(claims format.ArtifactManifestClaims) *Update {
	files := make([]UpdateFile, 0, len(claims.Files))
	for _, file := range claims.Files {
		files = append(files, UpdateFile{Path: file.Path, Size: file.Size, SHA256: file.SHA256})
	}
	return &Update{
		Release:   claims.Sub,
		Name:      claims.Name,
		Channel:   claims.Channel,
		Version:   claims.Version,
		Published: time.Unix(claims.Pub, 0).UTC(),
		Files:     files,
	}
}

func (l *License) CheckUpdate(ctx context.Context, slug string, channel string) (*Update, error) {
	var update *Update
	err := l.do(func(c *core) error {
		checked, err := c.checkUpdate(ctx, slug, channel)
		update = checked
		return err
	})
	return update, err
}

func (l *License) Download(ctx context.Context, file string, dst string) error {
	var ticket transferTicket
	err := l.do(func(c *core) error {
		requested, err := c.requestDownload(ctx, file)
		ticket = requested
		return err
	})
	if err != nil {
		return err
	}
	if err := installFile(ctx, ticket, dst); err != nil {
		return err
	}
	return l.do(func(c *core) error { return c.rememberInstalled(ctx, ticket.bundle) })
}

func originOf(link string) string {
	parsed, err := url.Parse(link)
	if err != nil {
		return ""
	}
	return parsed.Scheme + "://" + parsed.Host
}

func (c *core) licensedTarget() (signedTarget, error) {
	if err := c.requireRoots(); err != nil {
		return signedTarget{}, err
	}
	if c.accepted == nil {
		return signedTarget{}, sdkError(CodeInvalidLicenseKey, nil, 0)
	}
	target := targetOf(c.accepted, c.store.saved.Epoch)
	if relay := c.relay(); relay != "" {
		target.Src = relay
	}
	return target, nil
}

func (c *core) verifyManifest(bundle string, saved *savedState) (*verifiedManifest, error) {
	result, err := format.VerifyArtifactManifestBundle(bundle, format.BundleOptions{
		Product:        c.settings.product,
		Roots:          c.settings.roots,
		DevRoot:        c.settings.devRoot,
		RevokedIssuers: c.settings.revokedIssuers,
		Now:            c.now(),
		State:          saved.formatState(),
	})
	if err != nil {
		return nil, documentFailure(err)
	}
	c.warnAll(result.Warnings)
	return &verifiedManifest{
		claims:  result.Manifest,
		expired: result.Status == format.StatusExpired,
		reason:  result.Reason,
		state:   result.State,
	}, nil
}

func (c *core) checkUpdate(ctx context.Context, slug string, asked string) (*Update, error) {
	target, err := c.licensedTarget()
	if err != nil {
		return nil, err
	}
	channel, err := channelToAsk(c.store.saved.UpdateChannel, asked)
	if err != nil {
		return nil, err
	}
	answer, err := c.client.signedGet(ctx, target, latestRoute(slug, channel), c.destination(target.Src))
	if err != nil {
		return nil, err
	}
	if answer.status != http.StatusOK {
		rejected := rejection(answer)
		if answer.status == http.StatusNotFound && !hasCode(rejected, codeActivationNotFound) {
			return nil, nil
		}
		return nil, rejected
	}
	release, err := readRelease(answer)
	if err != nil {
		return nil, err
	}
	manifest, err := c.verifyManifest(release.manifest, c.store.saved)
	if isStale(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	claims := manifest.claims
	if _, isInstalled := c.store.saved.Memory.MaxIatBySub[claims.Sub]; isInstalled {
		return nil, nil
	}
	if err := manifestFailure(manifest); err != nil {
		return nil, err
	}
	if claims.Name != slug || channel != "" && claims.Channel != channel {
		return nil, staleManifest()
	}
	for _, file := range claims.Files {
		if _, ok := release.fileIDs[file.Path]; !ok {
			return nil, serverError(answer.status)
		}
	}
	c.release = &acceptedRelease{bundle: release.manifest, fileIDs: maps.Clone(release.fileIDs)}
	return updateOf(claims), nil
}

func (c *core) requestDownload(ctx context.Context, file string) (transferTicket, error) {
	release := c.release
	if release == nil {
		return transferTicket{}, invalidConfig("checkUpdate", nil)
	}
	target, err := c.licensedTarget()
	if err != nil {
		return transferTicket{}, err
	}
	manifest, err := c.verifyManifest(release.bundle, c.store.saved)
	if err != nil {
		return transferTicket{}, err
	}
	if err := manifestFailure(manifest); err != nil {
		return transferTicket{}, err
	}
	at := slices.IndexFunc(manifest.claims.Files, func(entry format.ArtifactFile) bool { return entry.Path == file })
	fileID, ok := release.fileIDs[file]
	if at < 0 || !ok {
		return transferTicket{}, invalidConfig("file", nil)
	}
	answer, err := c.signedPost(ctx, target, artifactsRoute+fileID+downloadSuffix, map[string]any{})
	if err != nil {
		return transferTicket{}, err
	}
	if answer.status != http.StatusOK {
		return transferTicket{}, rejection(answer)
	}
	link, err := readDownload(answer)
	if err != nil {
		return transferTicket{}, err
	}
	return transferTicket{url: link, entry: manifest.claims.Files[at], bundle: release.bundle, dest: c.destination(originOf(link))}, nil
}

func (c *core) rememberInstalled(ctx context.Context, bundle string) error {
	return c.commit(ctx, func(saved *savedState) (*savedState, error) {
		manifest, err := c.verifyManifest(bundle, saved)
		if err != nil || manifest.expired {
			return nil, err
		}
		next := saved.clone()
		next.remember(manifest.state)
		if next.UpdateChannel == "" {
			next.UpdateChannel = manifest.claims.Channel
		}
		return next, nil
	})
}

type watchedBody struct {
	body    io.Reader
	timer   *time.Timer
	timeout time.Duration
	failure error
}

func (b *watchedBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	b.timer.Reset(b.timeout)
	if err != nil && err != io.EOF {
		b.failure = err
	}
	return n, err
}

func openTransfer(ctx context.Context, link string, dest destination) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, networkError(dest, err)
	}
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, networkError(dest, err)
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		return nil, serverError(response.StatusCode)
	}
	return response, nil
}

func transfer(ctx context.Context, ticket transferTicket, target io.Writer) error {
	dest := ticket.dest
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	timer := time.AfterFunc(dest.timeout, cancel)
	defer timer.Stop()
	response, err := openTransfer(ctx, ticket.url, dest)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	size := ticket.entry.Size
	if response.ContentLength > size {
		return errNotVerified
	}
	body := &watchedBody{body: response.Body, timer: timer, timeout: dest.timeout}
	hash := sha256.New()
	written, err := io.Copy(io.MultiWriter(target, hash), io.LimitReader(body, size+1))
	switch {
	case body.failure != nil:
		return networkError(dest, body.failure)
	case err != nil:
		return err
	case written != size || hex.EncodeToString(hash.Sum(nil)) != ticket.entry.SHA256:
		return errNotVerified
	}
	return nil
}

func temporaryName(name string) (string, error) {
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		return "", err
	}
	return name + "." + hex.EncodeToString(suffix) + temporarySuffix, nil
}

func writeVerified(ctx context.Context, root *os.Root, name string, ticket transferTicket) (err error) {
	file, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, filePermissions)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	if err := transfer(ctx, ticket, file); err != nil {
		return err
	}
	return file.Sync()
}

func syncFolder(root *os.Root, name string) {
	dir, err := root.Open(name)
	if err != nil {
		return
	}
	defer dir.Close()
	_ = dir.Sync()
}

func installFile(ctx context.Context, ticket transferTicket, dst string) error {
	err := placeFile(ctx, ticket, dst)
	var known *Error
	switch {
	case err == nil:
		return nil
	case errors.Is(err, errNotVerified):
		return sdkError(CodeArtifactIntegrityFailed, nil, 0)
	case errors.As(err, &known):
		return err
	}
	return invalidConfig("dst", err)
}

func placeFile(ctx context.Context, ticket transferTicket, dst string) error {
	if dst == "" {
		return os.ErrInvalid
	}
	if err := os.MkdirAll(dst, dirPermissions); err != nil {
		return err
	}
	root, err := os.OpenRoot(dst)
	if err != nil {
		return err
	}
	defer root.Close()
	name := ticket.entry.Path
	folder := path.Dir(name)
	if err := root.MkdirAll(folder, dirPermissions); err != nil {
		return err
	}
	temporary, err := temporaryName(name)
	if err != nil {
		return err
	}
	if err := writeVerified(ctx, root, temporary, ticket); err != nil {
		_ = root.Remove(temporary)
		return err
	}
	if err := root.Rename(temporary, name); err != nil {
		_ = root.Remove(temporary)
		return err
	}
	syncFolder(root, folder)
	return nil
}

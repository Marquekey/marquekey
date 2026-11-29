package marquekey

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
)

const (
	codeLeaseNotFound ErrorCode = "lease_not_found"
	codePoolExhausted ErrorCode = "pool_exhausted"
	leaseKindLease              = "lease"
	leaseKindBorrow             = "borrow"
	leaseCheckout               = "checkout"
	leaseRenew                  = "renew"
	leaseBorrow                 = "borrow"
	leaseRelease                = "release"
	leaseRoutePrefix            = "leases/"
)

var leaseIDPattern = regexp.MustCompile(`^lea_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)

type leased struct {
	bundle     string
	renewAfter int64
}

func leaseRoute(operation string) string {
	return leaseRoutePrefix + operation
}

func isDocumentRoute(route string) bool {
	return route == routeRefresh || strings.HasPrefix(route, leaseRoutePrefix) && route != leaseRoute(leaseRelease)
}

func isLeaseKind(kind string) bool {
	return kind == "" || kind == leaseKindLease || kind == leaseKindBorrow
}

func readLease(answer reply) (leased, error) {
	var body struct {
		LeaseID    *string `json:"leaseId"`
		Bundle     *string `json:"bundle"`
		ExpiresAt  *string `json:"expiresAt"`
		RenewAfter *string `json:"renewAfter"`
		ServerTime *string `json:"serverTime"`
	}
	invalid := serverError(answer.status)
	if json.Unmarshal(answer.body, &body) != nil || body.LeaseID == nil || !leaseIDPattern.MatchString(*body.LeaseID) || !isBundle(body.Bundle) {
		return leased{}, invalid
	}
	renewAfter, isRenewal := timestampOf(body.RenewAfter)
	_, isExpiry := timestampOf(body.ExpiresAt)
	if _, isTime := timestampOf(body.ServerTime); !isRenewal || !isExpiry || !isTime {
		return leased{}, invalid
	}
	return leased{bundle: *body.Bundle, renewAfter: renewAfter}, nil
}

func readReleased(answer reply) error {
	var body struct {
		LeaseID    *string `json:"leaseId"`
		ReleasedAt *string `json:"releasedAt"`
	}
	if json.Unmarshal(answer.body, &body) != nil || body.LeaseID == nil || !leaseIDPattern.MatchString(*body.LeaseID) {
		return serverError(answer.status)
	}
	if _, ok := timestampOf(body.ReleasedAt); !ok {
		return serverError(answer.status)
	}
	return nil
}

func leaseKindAfter(operation string, current string) string {
	switch {
	case operation == leaseBorrow:
		return leaseKindBorrow
	case operation == leaseRenew && current != "":
		return current
	}
	return leaseKindLease
}

func (s *savedState) withDocumentLease(grace int64, kind string) *savedState {
	next := s.clone()
	next.LeaseKind, next.Released = "", nil
	if grace == 0 {
		next.LeaseKind = kind
	}
	return next
}

func (l *License) Borrow(ctx context.Context, seconds int64) error {
	if seconds < 1 || !isCounter(seconds) {
		return invalidConfig("seconds", nil)
	}
	return l.do(func(c *core) error {
		if err := c.requireRoots(); err != nil {
			return err
		}
		target, err := c.leaseTarget()
		if err != nil {
			return err
		}
		return c.lease(ctx, target, leaseBorrow, seconds)
	})
}

func (l *License) Release(ctx context.Context) error {
	return l.do(func(c *core) error { return c.releaseLease(ctx) })
}

func (c *core) leaseTarget() (signedTarget, error) {
	if c.accepted != nil {
		return targetOf(c.accepted, c.store.saved.Epoch), nil
	}
	if released := c.store.saved.Released; released != nil {
		return *released, nil
	}
	return signedTarget{}, sdkError(CodeInvalidLicenseKey, nil, 0)
}

func (c *core) awaitsCheckout() bool {
	return c.store.saved.Released != nil && !c.isReleased
}

func (c *core) hasWork() bool {
	return c.store.saved.Bundle != "" || c.awaitsCheckout()
}

func (c *core) lease(ctx context.Context, target signedTarget, operation string, seconds int64) error {
	epoch := c.store.saved.Epoch
	body := map[string]any{}
	if seconds > 0 {
		body["seconds"] = seconds
	}
	answer, err := c.signedPost(ctx, target, leaseRoute(operation), body)
	if err != nil {
		return err
	}
	if answer.status != 200 {
		rejected := rejection(answer)
		if hasCode(rejected, codePoolExhausted) {
			if err := c.commit(ctx, withPoolExhausted); err != nil {
				return err
			}
		}
		return rejected
	}
	got, err := readLease(answer)
	if err != nil {
		return err
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		if saved.Epoch != epoch {
			return nil, nil
		}
		document, err := c.verify(got.bundle, saved, false, false)
		if err != nil {
			return nil, err
		}
		if err := c.assertNotExpired(document); err != nil {
			return nil, err
		}
		next := saved.clone()
		next.remember(document.state)
		c.renewal(next, got.renewAfter)
		next.Bundle, next.LeaseKind, next.Released = got.bundle, leaseKindAfter(operation, saved.LeaseKind), nil
		next.ServerStatus, next.ServerReason = serverStatusActive, ""
		return next, nil
	})
	if err != nil {
		return err
	}
	c.isReleased = false
	return c.adopt(ctx)
}

func withPoolExhausted(saved *savedState) (*savedState, error) {
	if saved.ServerReason == string(codePoolExhausted) {
		return nil, nil
	}
	next := saved.clone()
	next.ServerReason = string(codePoolExhausted)
	return next, nil
}

func (c *core) keepLease(ctx context.Context, check *checkIn, explicit bool) (int64, error) {
	if c.relay() != "" {
		return 0, nil
	}
	document := c.accepted
	if document == nil {
		released := c.store.saved.Released
		if released == nil || !explicit && c.isReleased {
			return 0, nil
		}
		return 0, c.lease(ctx, *released, leaseCheckout, 0)
	}
	target := targetOf(document, c.store.saved.Epoch)
	kind := c.store.saved.LeaseKind
	if check != nil && check.reason == string(codeLeaseNotFound) {
		if kind != "" && c.isUsable() {
			return document.claims.Exp, nil
		}
		return 0, c.lease(ctx, target, leaseCheckout, 0)
	}
	if explicit || kind == "" || check == nil || check.serverStatus != serverStatusActive {
		return 0, nil
	}
	err := c.lease(ctx, target, leaseRenew, 0)
	switch {
	case hasCode(err, codePoolExhausted):
		return document.claims.Exp, nil
	case hasCode(err, codeLeaseNotFound):
		return 0, c.commit(ctx, func(saved *savedState) (*savedState, error) {
			next := saved.clone()
			next.LeaseKind = ""
			return next, nil
		})
	}
	return 0, err
}

func (c *core) releaseLease(ctx context.Context) error {
	document := c.accepted
	if document == nil {
		c.isReleased = true
		return nil
	}
	target := targetOf(document, c.store.saved.Epoch)
	answer, err := c.signedPost(ctx, target, leaseRoute(leaseRelease), map[string]any{})
	if err != nil {
		return err
	}
	if answer.status != 200 {
		return rejection(answer)
	}
	if err := readReleased(answer); err != nil {
		return err
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := saved.withoutDocument()
		next.Lkh, next.ActivationID = saved.Lkh, saved.ActivationID
		released := target
		next.Released = &released
		return next, nil
	})
	if err != nil {
		return err
	}
	c.accepted, c.failure = nil, ""
	c.isReleased = true
	return nil
}

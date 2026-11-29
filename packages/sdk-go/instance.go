package marquekey

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"

	"marquekey.com/go/format"
)

const (
	routeActivate       = "activate"
	routeRefresh        = "refresh"
	routeHeartbeat      = "heartbeat"
	routeDeactivate     = "deactivate"
	routeRedeemCode     = "activation-links/redeem"
	routeTrialClaim     = "trial/claim"
	routeTrialRequests  = "trial/requests"
	routeLatestArtifact = "artifacts/latest"
)

var jsonHeaders = map[string]string{"Content-Type": "application/json"}

type activationInput struct {
	lkh      string
	epoch    int64
	takeover bool
}

type instanceClient struct {
	settings  *settings
	identity  identity
	onSkew    func()
	onRequest func(ctx context.Context, fingerprint string) error
	onRelay   func(ctx context.Context, server string, isRelay bool) error
	mu        sync.Mutex
	skew      int64
}

func keyHashOf(key string) (string, error) {
	lkh, err := format.LicenseKeyHash(key)
	if err != nil {
		return "", sdkError(CodeInvalidLicenseKey, nil, 0)
	}
	return lkh, nil
}

func (c *instanceClient) now() int64 {
	return c.settings.clock().Unix()
}

func (c *instanceClient) signingTime() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now() + c.skew
}

func (c *instanceClient) withClockRetry(run func(at int64) (reply, error)) (reply, error) {
	answer, err := run(c.signingTime())
	if err != nil {
		return answer, err
	}
	serverTime, isSkewed := skewedServerTime(answer)
	if !isSkewed {
		return answer, nil
	}
	c.mu.Lock()
	c.skew = serverTime - c.now()
	skew := c.skew
	c.mu.Unlock()
	if skew > clockToleranceSeconds || skew < -clockToleranceSeconds {
		c.onSkew()
	}
	return run(c.signingTime())
}

func (c *instanceClient) activate(ctx context.Context, server string, input activationInput, dest destination) (activated, error) {
	credential := format.LicenseCredential{LicenseKeyHash: input.lkh}
	return c.requestActivation(ctx, server, routeActivate, credential, input, dest)
}

func (c *instanceClient) redeemActivationCode(ctx context.Context, server string, code string, epoch int64, dest destination) (activated, error) {
	credential := format.LicenseCredential{ActivationCode: code}
	return c.requestActivation(ctx, server, routeRedeemCode, credential, activationInput{epoch: epoch}, dest)
}

func (c *instanceClient) requestActivation(ctx context.Context, server string, route string, credential format.LicenseCredential, input activationInput, dest destination) (activated, error) {
	answer, err := c.withClockRetry(func(at int64) (reply, error) {
		created, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
			CreateRequestInput: format.CreateRequestInput{Key: c.identity.key, Product: c.settings.product, Now: at},
			Mode:               c.settings.mode,
			Credential:         credential,
			Epoch:              input.epoch,
			Takeover:           input.takeover,
			InstanceReport:     format.InstanceReport{Version: c.settings.version},
		})
		if err != nil {
			return reply{}, invalidConfig("Product", err)
		}
		if err := c.onRequest(ctx, created.Fingerprint); err != nil {
			return reply{}, err
		}
		body, _ := json.Marshal(map[string]string{"request": created.Token})
		return send(ctx, http.MethodPost, server+instanceTargetAnchor+route, jsonHeaders, body, dest)
	})
	if err != nil {
		return activated{}, err
	}
	if err := c.noteRelay(ctx, server, answer); err != nil {
		return activated{}, err
	}
	if answer.status != http.StatusOK && answer.status != http.StatusCreated {
		return activated{}, rejection(answer)
	}
	return readActivated(answer)
}

func (c *instanceClient) trialRequest(epoch int64, opts TrialOptions) (format.CreatedRequest, error) {
	created, err := format.CreateTrialRequest(format.CreateTrialRequestInput{
		CreateRequestInput: format.CreateRequestInput{Key: c.identity.key, Product: c.settings.product, Now: c.signingTime()},
		Epoch:              epoch,
		ReturnURL:          opts.ReturnURL,
		Email:              opts.Email,
	})
	if err != nil {
		return format.CreatedRequest{}, invalidConfig("ReturnURL", err)
	}
	return created, nil
}

func (c *instanceClient) claimTrial(ctx context.Context, server string, nonce string, dest destination) (activated, error) {
	answer, err := c.withClockRetry(func(at int64) (reply, error) {
		created, err := format.CreateTrialClaim(format.CreateRequestInput{Key: c.identity.key, Product: c.settings.product, Now: at, Nonce: nonce})
		if err != nil {
			return reply{}, invalidConfig("Product", err)
		}
		if err := c.onRequest(ctx, created.Fingerprint); err != nil {
			return reply{}, err
		}
		body, _ := json.Marshal(map[string]string{"claim": created.Token})
		return send(ctx, http.MethodPost, server+instanceTargetAnchor+routeTrialClaim, jsonHeaders, body, dest)
	})
	if err != nil {
		return activated{}, err
	}
	if answer.status != http.StatusOK {
		return activated{}, rejection(answer)
	}
	return readActivated(answer)
}

func (c *instanceClient) signedGet(ctx context.Context, target signedTarget, route string, dest destination) (reply, error) {
	url := target.Src + instanceTargetAnchor + route
	return c.withClockRetry(func(at int64) (reply, error) {
		headers, err := format.SignInstanceRequest(format.SignInstanceRequestInput{
			Method:  http.MethodGet,
			URL:     url,
			License: target.Sub,
			Epoch:   target.Epoch,
			Key:     c.identity.key,
			Now:     at,
		})
		if err != nil {
			return reply{}, invalidConfig("Product", err)
		}
		return send(ctx, http.MethodGet, url, headers, nil, dest)
	})
}

func (c *instanceClient) signedPost(ctx context.Context, target signedTarget, route string, body any, dest destination) (reply, error) {
	url := target.Src + instanceTargetAnchor + route
	text, err := json.Marshal(body)
	if err != nil {
		return reply{}, err
	}
	return c.withClockRetry(func(at int64) (reply, error) {
		headers, err := format.SignInstanceRequest(format.SignInstanceRequestInput{
			Method:  http.MethodPost,
			URL:     url,
			Body:    text,
			License: target.Sub,
			Epoch:   target.Epoch,
			Key:     c.identity.key,
			Now:     at,
		})
		if err != nil {
			return reply{}, invalidConfig("Product", err)
		}
		if isDocumentRoute(route) {
			fingerprint, err := format.InstanceRequestFingerprint(format.InstanceRequestFingerprintInput{Method: http.MethodPost, URL: url, Body: text, Headers: headers})
			if err != nil {
				return reply{}, invalidConfig("Product", err)
			}
			if err := c.onRequest(ctx, fingerprint); err != nil {
				return reply{}, err
			}
		}
		headers["Content-Type"] = jsonHeaders["Content-Type"]
		return send(ctx, http.MethodPost, url, headers, text, dest)
	})
}

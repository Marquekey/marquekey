package marquekey

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"unicode"
)

const trialOfferSuffix = "/trial?mode="

type trialOffer struct {
	Available *bool   `json:"available"`
	Days      *int64  `json:"days"`
	URL       *string `json:"url"`
}

func fetchTrialOffer(ctx context.Context, server string, s *settings, dest destination) (*trialOffer, error) {
	target := server + publicProductsPath + url.PathEscape(s.product) + trialOfferSuffix + string(s.mode)
	answer, err := send(ctx, http.MethodGet, target, nil, nil, dest)
	if err != nil {
		return nil, err
	}
	if answer.status != http.StatusOK {
		return nil, rejection(answer)
	}
	var offer trialOffer
	if json.Unmarshal(answer.body, &offer) != nil || offer.Available == nil || offer.Days != nil && *offer.Days <= 0 {
		return nil, serverError(answer.status)
	}
	return &offer, nil
}

type trialRequestBody struct {
	Request string `json:"request"`
	Mode    string `json:"mode"`
}

type trialRequestAnswer struct {
	URL string `json:"url"`
}

func postTrialRequest(ctx context.Context, server string, request string, storeURL string, s *settings, dest destination) (string, error) {
	body, _ := json.Marshal(trialRequestBody{Request: request, Mode: string(s.mode)})
	answer, err := send(ctx, http.MethodPost, server+instanceTargetAnchor+routeTrialRequests, jsonHeaders, body, dest)
	if err != nil {
		return "", err
	}
	if answer.status != http.StatusCreated {
		return "", rejection(answer)
	}
	var kept trialRequestAnswer
	if json.Unmarshal(answer.body, &kept) != nil || !strings.HasPrefix(kept.URL, storeURL+"#id=") {
		return "", serverError(answer.status)
	}
	return kept.URL, nil
}

func withLicense(ctx context.Context, cfg Config, use func(*License) error) error {
	license, err := Load(ctx, cfg)
	if err != nil {
		return err
	}
	defer license.Close()
	return use(license)
}

func loaded(ctx context.Context, cfg Config, use func(*License) error) (*License, error) {
	license, err := Load(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := use(license); err != nil {
		license.Close()
		return nil, err
	}
	return license, nil
}

func TrialURL(cfg Config, opts TrialOptions) (string, error) {
	ctx := context.Background()
	var link string
	err := withLicense(ctx, cfg, func(license *License) error {
		return license.do(func(c *core) error {
			created, err := c.trialURL(ctx, opts)
			link = created
			return err
		})
	})
	return link, err
}

func ClaimTrial(ctx context.Context, cfg Config) (*License, error) {
	return loaded(ctx, cfg, func(license *License) error {
		return license.do(func(c *core) error { return c.claimTrial(ctx) })
	})
}

func RedeemActivationCode(ctx context.Context, cfg Config, code string) (*License, error) {
	return loaded(ctx, cfg, func(license *License) error {
		return license.do(func(c *core) error { return c.redeemActivationCode(ctx, code) })
	})
}

func (c *core) trialURL(ctx context.Context, opts TrialOptions) (string, error) {
	server := c.installationServer()
	if server == "" || len(c.settings.roots) == 0 {
		return "", nil
	}
	offer, err := fetchTrialOffer(ctx, server, c.settings, c.destination(server))
	if err != nil || !*offer.Available || offer.URL == nil {
		return "", err
	}
	created, err := c.client.trialRequest(c.store.saved.Epoch, opts)
	if err != nil {
		return "", err
	}
	link, err := postTrialRequest(ctx, server, created.Token, *offer.URL, c.settings, c.destination(server))
	if err != nil {
		return "", err
	}
	err = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := saved.clone()
		next.TrialNonce = created.Nonce
		return next, nil
	})
	if err != nil {
		return "", err
	}
	return link, nil
}

func (c *core) claimTrial(ctx context.Context) error {
	if err := c.requireRoots(); err != nil {
		return err
	}
	saved := c.store.saved
	if saved.TrialNonce == "" {
		return invalidConfig("TrialURL", nil)
	}
	server := c.installationServer()
	if server == "" {
		return invalidConfig("Server", nil)
	}
	answer, err := c.client.claimTrial(ctx, server, saved.TrialNonce, c.destination(server))
	if err != nil {
		return err
	}
	if err := c.installActivation(ctx, answer, "", saved.Epoch); err != nil {
		return err
	}
	return c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := saved.clone()
		next.TrialNonce = ""
		return next, nil
	})
}

func isCodeSeparator(r rune) bool {
	return r == '-' || unicode.IsSpace(r)
}

func (c *core) redeemActivationCode(ctx context.Context, code string) error {
	if err := c.requireRoots(); err != nil {
		return err
	}
	if strings.TrimFunc(code, isCodeSeparator) == "" {
		return invalidConfig("code", nil)
	}
	server := c.installationServer()
	if server == "" {
		return invalidConfig("Server", nil)
	}
	epoch := c.store.saved.Epoch
	answer, err := c.client.redeemActivationCode(ctx, server, code, epoch, c.destination(server))
	if err != nil {
		return err
	}
	return c.installActivation(ctx, answer, "", epoch)
}

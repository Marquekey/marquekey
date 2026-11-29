package marquekey

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
)

const (
	linkURLMaxBytes     = 2048
	linksRetrySeconds   = 60
	publicProductsPath  = "/v1/public/products/"
	publicLinksPath     = "/v1/public/links"
	publicLinksSchema   = "publicLinks.v1"
	brandingSchema      = "branding.v1"
	featureKeyMaxLength = 128
)

type productLinks struct {
	BuyURL          string            `json:"buyUrl,omitempty"`
	SalesContactURL string            `json:"salesContactUrl,omitempty"`
	UpgradeURLs     map[string]string `json:"upgradeUrls,omitempty"`
}

func isPublicURL(text string) bool {
	if text == "" || len(text) > linkURLMaxBytes {
		return false
	}
	parsed, err := url.Parse(text)
	return err == nil && (parsed.Scheme == "https" || parsed.Scheme == "http") && parsed.Host != ""
}

func parseLinks(body []byte) (*productLinks, bool) {
	var raw struct {
		Schema          string            `json:"schema"`
		BuyURL          *string           `json:"buyUrl"`
		SalesContactURL *string           `json:"salesContactUrl"`
		UpgradeURLs     map[string]string `json:"upgradeUrls"`
	}
	if json.Unmarshal(body, &raw) != nil || (raw.Schema != "" && raw.Schema != publicLinksSchema) {
		return nil, false
	}
	links := &productLinks{}
	if raw.BuyURL != nil && isPublicURL(*raw.BuyURL) {
		links.BuyURL = *raw.BuyURL
	}
	if raw.SalesContactURL != nil && isPublicURL(*raw.SalesContactURL) {
		links.SalesContactURL = *raw.SalesContactURL
	}
	for feature, link := range raw.UpgradeURLs {
		if feature == "" || len(feature) > featureKeyMaxLength || !isPublicURL(link) {
			continue
		}
		if links.UpgradeURLs == nil {
			links.UpgradeURLs = map[string]string{}
		}
		links.UpgradeURLs[feature] = link
	}
	return links, true
}

func linksOf(text string) *productLinks {
	if text == "" {
		return nil
	}
	links, ok := parseLinks([]byte(text))
	if !ok {
		return nil
	}
	return links
}

func brandingSalesContact(text string) string {
	if text == "" {
		return ""
	}
	var raw struct {
		Links struct {
			SalesContactURL *string `json:"salesContactUrl"`
		} `json:"links"`
	}
	if json.Unmarshal([]byte(text), &raw) != nil || raw.Links.SalesContactURL == nil || !isPublicURL(*raw.Links.SalesContactURL) {
		return ""
	}
	return *raw.Links.SalesContactURL
}

func upgradeLinkFor(links *productLinks, brandingSales string, feature string, configured string) string {
	if links == nil {
		links = &productLinks{}
	}
	sales := firstOf(links.SalesContactURL, brandingSales)
	if feature == "" {
		return firstOf(links.BuyURL, sales, configured)
	}
	if link, own := links.UpgradeURLs[feature]; own {
		return firstOf(link, sales, configured, links.BuyURL)
	}
	return firstOf(sales, configured, links.BuyURL)
}

func firstOf(candidates ...string) string {
	for _, candidate := range candidates {
		if candidate != "" {
			return candidate
		}
	}
	return ""
}

func fetchLinks(ctx context.Context, s *settings, dest destination) (string, error) {
	query := "product=" + url.QueryEscape(s.product) + "&mode=" + url.QueryEscape(string(s.mode))
	answer, err := send(ctx, http.MethodGet, dest.src+publicLinksPath+"?"+query, nil, nil, dest)
	if err != nil {
		return "", err
	}
	if answer.status != http.StatusOK {
		return "", rejection(answer)
	}
	links, ok := parseLinks(answer.body)
	if !ok {
		return "", rejection(answer)
	}
	text, err := json.Marshal(links)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(text)), nil
}

func fetchBranding(ctx context.Context, s *settings, dest destination) (string, error) {
	target := dest.src + publicProductsPath + url.PathEscape(s.product) + "/branding?mode=" + url.QueryEscape(string(s.mode))
	answer, err := send(ctx, http.MethodGet, target, nil, nil, dest)
	if err != nil {
		return "", err
	}
	if answer.status != http.StatusOK {
		return "", rejection(answer)
	}
	var raw struct {
		Schema string `json:"schema"`
		Links  struct {
			SalesContactURL *string `json:"salesContactUrl"`
		} `json:"links"`
	}
	if json.Unmarshal([]byte(answer.body), &raw) != nil || (raw.Schema != "" && raw.Schema != brandingSchema) {
		return "", rejection(answer)
	}
	var sales *string
	if raw.Links.SalesContactURL != nil && isPublicURL(*raw.Links.SalesContactURL) {
		sales = raw.Links.SalesContactURL
	}
	text, err := json.Marshal(struct {
		Links struct {
			SalesContactURL *string `json:"salesContactUrl"`
		} `json:"links"`
	}{Links: struct {
		SalesContactURL *string `json:"salesContactUrl"`
	}{SalesContactURL: sales}})
	if err != nil {
		return "", err
	}
	return string(text), nil
}

func (c *core) linksTarget() string {
	if relay := c.relay(); relay != "" {
		return relay
	}
	if c.accepted != nil && !c.accepted.issuerRevoked {
		return c.accepted.claims.Src
	}
	if c.store.saved.Server != "" {
		return c.store.saved.Server
	}
	return c.settings.server
}

func (c *core) refreshLinksWhenDue(ctx context.Context) {
	if c.now() < c.linksDueAt {
		return
	}
	target := c.linksTarget()
	if target == "" {
		return
	}
	dest := c.destination(target)
	links, linksErr := fetchLinks(ctx, c.settings, dest)
	branding, brandingErr := fetchBranding(ctx, c.settings, dest)
	if linksErr != nil && brandingErr != nil {
		c.linksDueAt = c.now() + linksRetrySeconds
		return
	}
	c.linksDueAt = max(c.store.saved.RenewAfter, c.now()+linksRetrySeconds)
	linksChanged := linksErr == nil && links != c.store.saved.Links
	brandingChanged := brandingErr == nil && branding != c.store.saved.Branding
	if !linksChanged && !brandingChanged {
		return
	}
	_ = c.commit(ctx, func(saved *savedState) (*savedState, error) {
		next := saved.clone()
		if linksChanged {
			next.Links = links
		}
		if brandingChanged {
			next.Branding = branding
		}
		return next, nil
	})
}

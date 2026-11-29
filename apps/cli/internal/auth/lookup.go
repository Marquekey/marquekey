package auth

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
)

const (
	productPrefix   = "prod_"
	productPageSize = 100
	maxProductPages = 1000
)

func (c *Connection) Mode(ctx context.Context) (string, error) {
	if c.mode != "" {
		return c.mode, nil
	}
	mode := c.Client.Mode
	if mode == "" {
		mode = c.keyMode()
	}
	if mode == "" {
		mode = c.dailyMode
	}
	if mode == "" {
		var credential CurrentCredential
		if err := c.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, &credential); err != nil {
			return "", err
		}
		mode = credential.Mode
	}
	c.mode = mode
	return mode, nil
}

func (c *Connection) keyMode() string {
	for _, mode := range []string{"test", "live"} {
		if strings.HasPrefix(c.Target.Token, "mk_sk_"+mode+"_") {
			return mode
		}
	}
	return ""
}

func (c *Connection) FindProduct(ctx context.Context, ref string) (map[string]any, bool, error) {
	if strings.HasPrefix(ref, productPrefix) {
		var product map[string]any
		if err := c.Call(ctx, api.Request{Method: http.MethodGet, Path: "/v1/products/" + url.PathEscape(ref)}, &product); err != nil {
			return nil, false, err
		}
		return product, true, nil
	}
	query := url.Values{"limit": {strconv.Itoa(productPageSize)}}
	for range maxProductPages {
		var page struct {
			Data       []map[string]any `json:"data"`
			NextCursor *string          `json:"nextCursor"`
		}
		if err := c.Call(ctx, api.Request{Method: http.MethodGet, Path: "/v1/products", Query: query}, &page); err != nil {
			return nil, false, err
		}
		for _, product := range page.Data {
			if product["slug"] == ref || product["id"] == ref {
				return product, true, nil
			}
		}
		if page.NextCursor == nil || *page.NextCursor == "" {
			break
		}
		query.Set("cursor", *page.NextCursor)
	}
	return nil, false, nil
}

func (c *Connection) ProductID(ctx context.Context, ref string) (string, bool, error) {
	if strings.HasPrefix(ref, productPrefix) {
		return ref, true, nil
	}
	product, found, err := c.FindProduct(ctx, ref)
	if err != nil || !found {
		return "", false, err
	}
	id, _ := product["id"].(string)
	return id, id != "", nil
}

func (c *Connection) Do(ctx context.Context, request api.Request) (*http.Response, error) {
	response, err := c.Client.Do(ctx, request)
	if err != nil {
		return nil, c.explain(err)
	}
	return response, nil
}

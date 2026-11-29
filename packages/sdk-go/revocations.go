package marquekey

import (
	"context"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"marquekey.com/go/format"
)

type mergedRevocations struct {
	revocations map[string]format.StoredRevocation
	revoked     []string
	warnings    []format.Warning
}

func mergeRevocations(tokens []string, s *settings, current map[string]format.StoredRevocation) (mergedRevocations, error) {
	result := mergedRevocations{revocations: current}
	for _, token := range tokens {
		verified, err := format.VerifyRevocationList(token, format.RevocationListOptions{
			Product:     s.product,
			Roots:       s.roots,
			Mod:         s.mode,
			Revocations: result.revocations,
		})
		if err != nil {
			return mergedRevocations{}, documentFailure(err)
		}
		result.revocations = verified.Revocations
		for _, kid := range verified.Revoked {
			if !slices.Contains(result.revoked, kid) {
				result.revoked = append(result.revoked, kid)
			}
		}
		for _, warning := range verified.Warnings {
			if !slices.Contains(result.warnings, warning) {
				result.warnings = append(result.warnings, warning)
			}
		}
	}
	return result, nil
}

func newestPerRoot(current, fetched map[string]format.StoredRevocation) map[string]format.StoredRevocation {
	newest := maps.Clone(current)
	if newest == nil {
		newest = map[string]format.StoredRevocation{}
	}
	for kid, list := range fetched {
		if stored, ok := newest[kid]; !ok || list.Seq > stored.Seq {
			newest[kid] = list
		}
	}
	return newest
}

func fetchRevocations(ctx context.Context, s *settings, dest destination, current map[string]format.StoredRevocation) (*mergedRevocations, error) {
	query := "aud=" + url.QueryEscape(s.product) + "&mod=" + string(s.mode)
	answer, err := send(ctx, http.MethodGet, dest.src+instanceTargetAnchor+"revocations?"+query, nil, nil, dest)
	if err != nil {
		return nil, err
	}
	if answer.status == http.StatusNoContent {
		return nil, nil
	}
	if answer.status != http.StatusOK {
		return nil, rejection(answer)
	}
	tokens := slices.DeleteFunc(strings.Split(string(answer.body), "\n"), func(token string) bool { return strings.TrimSpace(token) == "" })
	merged, err := mergeRevocations(tokens, s, current)
	if err != nil {
		return nil, err
	}
	return &merged, nil
}

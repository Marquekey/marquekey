package marquekey

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"

	"marquekey.com/go/format"
)

const requestExpiredReason = "request_expired"

var relayRoutes = []string{routeRefresh, routeHeartbeat, routeDeactivate}

func isRelayRoute(route string) bool {
	return slices.Contains(relayRoutes, route)
}

func isRelayReply(answer reply) bool {
	var body struct {
		Relay bool `json:"relay"`
	}
	return json.Unmarshal(answer.body, &body) == nil && body.Relay
}

var relayFingerprint = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func relayedRequestOf(answer reply) string {
	var body struct {
		Relay bool   `json:"relay"`
		Req   string `json:"req"`
	}
	if json.Unmarshal(answer.body, &body) != nil || !body.Relay || !relayFingerprint.MatchString(body.Req) {
		return ""
	}
	return body.Req
}

func relayOf(saved *savedState, configured string) string {
	server := saved.Server
	if server == "" {
		server = configured
	}
	if saved.Relay == "" || saved.Relay != server {
		return ""
	}
	return server
}

func withRelay(saved *savedState, server string, isRelay bool) *savedState {
	if isRelay == (saved.Relay == server) {
		return nil
	}
	next := saved.clone()
	next.Relay = ""
	if isRelay {
		next.Relay = server
	}
	return next
}

func createRelayRequest(key format.CreateRequestInput, target signedTarget, route string, report format.InstanceReport) (format.CreatedRequest, error) {
	if route == routeDeactivate {
		return format.CreateDeactivationRequest(format.CreateDeactivationRequestInput{CreateRequestInput: key, Sub: target.Sub, Epoch: target.Epoch})
	}
	return format.CreateRefreshRequest(format.CreateRefreshRequestInput{CreateRequestInput: key, Sub: target.Sub, Epoch: target.Epoch, InstanceReport: report})
}

func (c *instanceClient) noteRelay(ctx context.Context, server string, answer reply) error {
	isRelay := isRelayReply(answer)
	if !isRelay && answer.status >= http.StatusInternalServerError {
		return nil
	}
	return c.onRelay(ctx, server, isRelay)
}

func (c *instanceClient) relayPost(ctx context.Context, server string, target signedTarget, route string, usage map[string]int64, dest destination) (reply, error) {
	sent := ""
	answer, err := c.withClockRetry(func(at int64) (reply, error) {
		key := format.CreateRequestInput{Key: c.identity.key, Product: c.settings.product, Now: at}
		report := format.InstanceReport{Version: c.settings.version}
		if len(usage) > 0 {
			report.Usage = usage
		}
		created, err := createRelayRequest(key, target, route, report)
		if err != nil {
			return reply{}, invalidConfig("Product", err)
		}
		sent = created.Fingerprint
		fields := map[string]any{"request": created.Token}
		if usage != nil {
			fields["usage"] = usage
		}
		body, err := json.Marshal(fields)
		if err != nil {
			return reply{}, err
		}
		return send(ctx, http.MethodPost, server+instanceTargetAnchor+route, jsonHeaders, body, dest)
	})
	if err != nil {
		return answer, err
	}
	if err := c.noteRelay(ctx, server, answer); err != nil {
		return answer, err
	}
	queued := relayedRequestOf(answer)
	if queued == "" && answer.status == http.StatusOK {
		queued = sent
	}
	if route == routeDeactivate || queued == "" {
		return answer, nil
	}
	return answer, c.onRequest(ctx, queued)
}

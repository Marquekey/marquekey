package listen

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"syscall"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

const (
	streamPath      = "/v1/dev/listen"
	firstRetryWait  = time.Second
	longestWait     = 30 * time.Second
	endTimeout      = 5 * time.Second
	defaultTimeout  = 10 * time.Second
	syntheticSuffix = " (trigger)"
)

var loopbackHosts = map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}

func ParseForwardTo(raw string) (*url.URL, error) {
	invalid := func(reason string) error {
		return &output.Error{Code: "invalid_flag", Message: "--forward-to " + reason, Path: "--forward-to"}
	}
	target, err := url.Parse(raw)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
		return nil, invalid("must be an http URL such as http://localhost:3000/webhooks")
	}
	if target.User != nil {
		return nil, invalid("must not carry credentials")
	}
	if !loopbackHosts[target.Hostname()] {
		return nil, invalid("only accepts localhost, 127.0.0.1 or ::1")
	}
	return target, nil
}

func refuseOutsideLoopback(_ string, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("%s is not a loopback address", host)
	}
	return nil
}

func forwarder(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{Timeout: timeout, Control: refuseOutsideLoopback}
	return &http.Client{
		Timeout:   timeout,
		Transport: &http.Transport{DialContext: dialer.DialContext, Proxy: nil},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

type ready struct {
	SessionID  string   `json:"sessionId"`
	Secret     string   `json:"secret"`
	Events     []string `json:"events"`
	ProductIDs []string `json:"productIds"`
	Resumed    bool     `json:"resumed"`
}

type delivery struct {
	DeliveryID string `json:"deliveryId"`
	Type       string `json:"type"`
	Synthetic  bool   `json:"synthetic"`
	Body       string `json:"body"`
	Signature  string `json:"signature"`
}

type outcome struct {
	Status   *int   `json:"status"`
	Error    string `json:"error,omitempty"`
	Duration time.Duration
}

type listener struct {
	app       *app.App
	conn      *auth.Connection
	target    *url.URL
	client    *http.Client
	sessionID string
}

func (l *listener) forward(ctx context.Context, message delivery) outcome {
	started := time.Now()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, l.target.String(), bytes.NewReader([]byte(message.Body)))
	if err != nil {
		return outcome{Error: "unreachable", Duration: time.Since(started)}
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Marquekey-Signature", message.Signature)
	request.Header.Set("Marquekey-Event", message.Type)
	request.Header.Set("Marquekey-Delivery", message.DeliveryID)
	response, err := l.client.Do(request)
	if err != nil {
		var timeout net.Error
		if errors.As(err, &timeout) && timeout.Timeout() {
			return outcome{Error: "timeout", Duration: time.Since(started)}
		}
		return outcome{Error: "unreachable", Duration: time.Since(started)}
	}
	_ = response.Body.Close()
	status := response.StatusCode
	return outcome{Status: &status, Duration: time.Since(started)}
}

func (l *listener) report(ctx context.Context, message delivery, result outcome) error {
	if message.Synthetic {
		return nil
	}
	body := map[string]any{"status": result.Status}
	if result.Error != "" {
		body["error"] = result.Error
	}
	return l.conn.JSON(ctx, http.MethodPost, "/v1/dev/listen-deliveries/"+url.PathEscape(message.DeliveryID)+"/result", body, nil)
}

func (l *listener) print(message delivery, result outcome) {
	answer := result.Error
	if result.Status != nil {
		answer = fmt.Sprint(*result.Status)
	}
	if l.app.Out.JSON {
		l.app.Out.Event(map[string]any{
			"type": "delivery", "deliveryId": message.DeliveryID, "event": message.Type, "synthetic": message.Synthetic,
			"status": result.Status, "error": result.Error, "durationMs": result.Duration.Milliseconds(),
		})
		return
	}
	color := output.Green
	if result.Status == nil || *result.Status < 200 || *result.Status >= 300 {
		color = output.Red
	}
	name := message.Type
	if message.Synthetic {
		name += syntheticSuffix
	}
	fmt.Fprintf(l.app.Stdout, "%s  %s  -> %s  %s  %s\n", l.app.Now().Format(time.TimeOnly), name,
		l.app.Out.Paint(color, answer), result.Duration.Round(time.Millisecond), l.app.Out.Paint(output.Dim, message.DeliveryID))
}

func (l *listener) onReady(event api.Event) error {
	var opened ready
	if err := json.Unmarshal([]byte(event.Data), &opened); err != nil {
		return output.Fail("not_an_instance", "the server sent a listen session that is not valid JSON")
	}
	l.sessionID = opened.SessionID
	if l.app.Out.JSON {
		l.app.Out.Event(map[string]any{"type": "ready", "sessionId": opened.SessionID, "secret": opened.Secret, "events": opened.Events, "resumed": opened.Resumed})
		return nil
	}
	if opened.Resumed {
		l.app.Out.Notice("Reconnected to %s", opened.SessionID)
		return nil
	}
	l.app.Out.Notice("Ready. Forwarding %d event types to %s", len(opened.Events), l.target)
	l.app.Out.Notice("Webhook signing secret: %s", opened.Secret)
	return nil
}

func (l *listener) onDelivery(ctx context.Context, event api.Event) error {
	var message delivery
	if err := json.Unmarshal([]byte(event.Data), &message); err != nil {
		return output.Fail("not_an_instance", "the server sent a delivery that is not valid JSON")
	}
	result := l.forward(ctx, message)
	l.print(message, result)
	return l.report(ctx, message, result)
}

func isFatal(err error) bool {
	typed, ok := output.As[*output.Error](err)
	if !ok {
		return false
	}
	return typed.Code == "listen_session_ended" || typed.Code == "invalid_flag" || (typed.Status >= 400 && typed.Status < 500)
}

func (l *listener) end() {
	if l.sessionID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), endTimeout)
	defer cancel()
	_ = l.conn.JSON(ctx, http.MethodDelete, streamPath+"/"+url.PathEscape(l.sessionID), nil, nil)
}

func (l *listener) run(ctx context.Context, query url.Values) error {
	lastID := ""
	wait := firstRetryWait
	for {
		progressed := false
		id, err := l.conn.Stream(ctx, streamPath, query, lastID, func(event api.Event) error {
			switch event.Name {
			case "ready":
				progressed = true
				return l.onReady(event)
			case "delivery":
				progressed = true
				return l.onDelivery(ctx, event)
			case "ended":
				return &output.Error{Code: "listen_session_ended", Message: "the listen session ended: another listen of this credential replaced it or it was closed"}
			}
			return nil
		})
		lastID = id
		if ctx.Err() != nil {
			l.end()
			l.app.Out.Result(map[string]any{"sessionId": l.sessionID})
			return nil
		}
		if err != nil && isFatal(err) {
			return err
		}
		if progressed {
			wait = firstRetryWait
		}
		l.app.Out.Notice("The connection was lost; reconnecting in %s", wait)
		select {
		case <-ctx.Done():
			continue
		case <-time.After(wait):
		}
		wait = min(wait*2, longestWait)
	}
}

func Command(a *app.App) *cobra.Command {
	var forwardTo, events string
	var rotate bool
	var timeout time.Duration
	cmd := &cobra.Command{
		Use:   "listen",
		Short: "Forward the webhook events of test mode to a local URL, signed like a webhook",
		Long: "Opens a listen session on the server and forwards each test mode event to --forward-to with the headers " +
			"Marquekey-Signature, Marquekey-Event and Marquekey-Delivery. The signing secret stays the same for this credential " +
			"until --rotate-secret. Ctrl-C ends the session.",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{"output": output.KindNDJSON},
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx := cmd.Context()
			target, err := ParseForwardTo(forwardTo)
			if err != nil {
				return err
			}
			if timeout <= 0 {
				return &output.Error{Code: "invalid_flag", Message: "--timeout must be more than 0", Path: "--timeout"}
			}
			conn, _, err := contexts.Connect(ctx, a)
			if err != nil {
				return err
			}
			if rotate {
				if err := conn.JSON(ctx, http.MethodPost, streamPath+"/rotate-secret", nil, nil); err != nil {
					return err
				}
			}
			query := url.Values{}
			if events != "" {
				query.Set("events", events)
			}
			if a.Out.Context != nil && a.Out.Context.Product != "" {
				query.Set("productId", a.Out.Context.Product)
			}
			l := &listener{app: a, conn: conn, target: target, client: forwarder(timeout)}
			return l.run(ctx, query)
		},
	}
	cmd.Flags().StringVar(&forwardTo, "forward-to", "", "local URL that receives the events (localhost, 127.0.0.1 or ::1)")
	cmd.Flags().StringVar(&events, "events", "", "events to receive, such as license.*,activation.created (all webhook events by default)")
	cmd.Flags().BoolVar(&rotate, "rotate-secret", false, "replace the signing secret of this credential before listening")
	cmd.Flags().DurationVar(&timeout, "timeout", defaultTimeout, "time the local URL has to answer each event")
	_ = cmd.MarkFlagRequired("forward-to")
	return cmd
}

func TriggerCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:         "trigger <event>",
		Short:       "Send a synthetic test event, such as license.created, to the open listen sessions of this credential",
		Long:        "Sends an example of the event through marquekey listen without changing any data. Run marquekey listen first.",
		Args:        cobra.ExactArgs(1),
		Annotations: map[string]string{"output": output.KindDocument},
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			conn, _, err := contexts.Connect(ctx, a)
			if err != nil {
				return err
			}
			body := map[string]any{"event": strings.TrimSpace(args[0])}
			if a.Out.Context != nil && a.Out.Context.Product != "" {
				body["productId"] = a.Out.Context.Product
			}
			var sent struct {
				Sessions int `json:"sessions"`
			}
			if err := conn.JSON(ctx, http.MethodPost, streamPath+"/trigger", body, &sent); err != nil {
				return err
			}
			if sent.Sessions == 0 {
				return &output.Error{Code: "listen_session_ended", Message: "no listen session of this credential receives " + args[0] + "; run marquekey listen first"}
			}
			a.Out.Human("Sent %s to %d listen session(s)", args[0], sent.Sessions)
			a.Out.Result(sent)
			return nil
		},
	}
}

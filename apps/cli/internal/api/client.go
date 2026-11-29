package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const ModeHeader = "Marquekey-Mode"

type Client struct {
	Origin      string
	Mode        string
	Token       string
	UserAgent   string
	Fingerprint string
	Debug       io.Writer
	Sleep       func(context.Context, time.Duration) error
	http        *http.Client
}

type Request struct {
	Method      string
	Path        string
	Query       url.Values
	Body        any
	RawBody     io.Reader
	ContentType string
	Accept      string
	Headers     http.Header
	RetryLimit  bool
}

type fingerprintMismatch struct {
	got string
}

func (e *fingerprintMismatch) Error() string {
	return "the certificate key " + e.got + " is not the pinned one"
}

func Fingerprint(cert *x509.Certificate) string {
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	return "sha256//" + base64.StdEncoding.EncodeToString(sum[:])
}

func IsLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func NormalizeURL(input string) (string, bool, error) {
	text := strings.TrimSpace(input)
	if text == "" {
		return "", false, output.Fail("invalid_flag", "enter the URL of the instance, such as https://api.example.com")
	}
	if !strings.Contains(text, "://") {
		text = "https://" + text
	}
	parsed, err := url.Parse(text)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return "", false, output.Fail("invalid_flag", "%s is not an http or https URL", input)
	}
	origin := strings.ToLower(parsed.Scheme + "://" + parsed.Host)
	return origin, origin != strings.TrimSpace(input), nil
}

func NewClient(origin string, token string, userAgent string) (*Client, error) {
	parsed, err := url.Parse(origin)
	if err != nil {
		return nil, output.Fail("invalid_flag", "%s is not a URL", origin)
	}
	if parsed.Scheme == "http" && !IsLoopback(parsed.Hostname()) {
		return nil, &output.Error{
			Code:    "tls_untrusted",
			Message: origin + " uses http; only https is accepted, except for localhost",
			Next:    []output.Next{{Command: "https://" + parsed.Host, Reason: "use the https URL of the instance"}},
		}
	}
	return &Client{Origin: origin, Token: token, UserAgent: userAgent}, nil
}

func (c *Client) tlsConfig() *tls.Config {
	config := &tls.Config{MinVersion: tls.VersionTLS12}
	if c.Fingerprint != "" {
		pinned := c.Fingerprint
		config.InsecureSkipVerify = true
		config.VerifyConnection = func(state tls.ConnectionState) error {
			if len(state.PeerCertificates) == 0 {
				return &fingerprintMismatch{got: "none"}
			}
			if got := Fingerprint(state.PeerCertificates[0]); got != pinned {
				return &fingerprintMismatch{got: got}
			}
			return nil
		}
	}
	return config
}

type Reachability struct {
	Address      string
	ThroughProxy bool
	IsTLS        bool
	CertExpires  time.Time
	Duration     time.Duration
}

func (c *Client) Reach(ctx context.Context) (Reachability, error) {
	started := time.Now()
	parsed, _ := url.Parse(c.Origin)
	host, port := parsed.Hostname(), parsed.Port()
	if port == "" {
		port = map[string]string{"https": "443", "http": "80"}[parsed.Scheme]
	}
	result := Reachability{Address: net.JoinHostPort(host, port), IsTLS: parsed.Scheme == "https"}
	probe, _ := http.NewRequest(http.MethodGet, c.Origin, nil)
	if proxy, _ := http.ProxyFromEnvironment(probe); proxy != nil {
		result.ThroughProxy = true
		return result, nil
	}
	if net.ParseIP(host) == nil {
		if _, err := net.DefaultResolver.LookupHost(ctx, host); err != nil {
			return result, c.networkError(err)
		}
	}
	conn, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", result.Address)
	if err != nil {
		return result, c.networkError(err)
	}
	defer conn.Close()
	if !result.IsTLS {
		result.Duration = time.Since(started)
		return result, nil
	}
	config := c.tlsConfig()
	config.ServerName = host
	secure := tls.Client(conn, config)
	handshake, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := secure.HandshakeContext(handshake); err != nil {
		return result, c.networkError(err)
	}
	if certificates := secure.ConnectionState().PeerCertificates; len(certificates) > 0 {
		result.CertExpires = certificates[0].NotAfter
	}
	result.Duration = time.Since(started)
	return result, nil
}

func (c *Client) httpClient() *http.Client {
	if c.http != nil {
		return c.http
	}
	config := c.tlsConfig()
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSClientConfig:       config,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	c.http = &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return c.http
}

func (c *Client) CloseIdleConnections() {
	if c.http != nil {
		c.http.CloseIdleConnections()
	}
}

func (c *Client) host() string {
	parsed, _ := url.Parse(c.Origin)
	return parsed.Host
}

func (c *Client) networkError(err error) *output.Error {
	host := c.host()
	if mismatch, ok := output.As[*fingerprintMismatch](err); ok {
		return &output.Error{
			Code:        "tls_untrusted",
			Message:     host + " presented another certificate key (" + mismatch.got + ") than the one saved for it",
			Fingerprint: mismatch.got,
		}
	}
	if verification, ok := output.As[*tls.CertificateVerificationError](err); ok && len(verification.UnverifiedCertificates) > 0 {
		return &output.Error{
			Code:        "tls_untrusted",
			Message:     "the certificate of " + host + " is not trusted by this computer",
			Fingerprint: Fingerprint(verification.UnverifiedCertificates[0]),
		}
	}
	if _, ok := output.As[*net.DNSError](err); ok {
		return output.Fail("unreachable_dns", "cannot resolve %s; check the URL and your network", host)
	}
	if timeout, ok := output.As[net.Error](err); ok && timeout.Timeout() {
		return output.Fail("unreachable_timeout", "%s did not answer in time", host)
	}
	if errors.Is(err, context.Canceled) {
		return &output.Error{Code: "interrupted", Message: "interrupted"}
	}
	return output.Fail("unreachable_connect", "cannot connect to %s: %v", host, err)
}

func (c *Client) build(ctx context.Context, request Request) (*http.Request, error) {
	target := c.Origin + request.Path
	if len(request.Query) > 0 {
		target += "?" + request.Query.Encode()
	}
	body := request.RawBody
	contentType := request.ContentType
	if request.Body != nil {
		encoded, err := json.Marshal(request.Body)
		if err != nil {
			return nil, output.Internal(err)
		}
		body = bytes.NewReader(encoded)
		contentType = "application/json"
	}
	httpRequest, err := http.NewRequestWithContext(ctx, request.Method, target, body)
	if err != nil {
		return nil, output.Internal(err)
	}
	for name, values := range request.Headers {
		httpRequest.Header[name] = values
	}
	if contentType != "" {
		httpRequest.Header.Set("Content-Type", contentType)
	}
	accept := request.Accept
	if accept == "" {
		accept = "application/json"
	}
	httpRequest.Header.Set("Accept", accept)
	httpRequest.Header.Set("Accept-Language", "en")
	httpRequest.Header.Set("User-Agent", c.UserAgent)
	if c.Token != "" {
		httpRequest.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if c.Mode != "" {
		httpRequest.Header.Set(ModeHeader, c.Mode)
	}
	return httpRequest, nil
}

func (c *Client) sleep(ctx context.Context, wait time.Duration) error {
	if c.Sleep != nil {
		return c.Sleep(ctx, wait)
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (c *Client) Do(ctx context.Context, request Request) (*http.Response, error) {
	canRetry := request.Method == http.MethodGet || request.RetryLimit
	var replay []byte
	if canRetry && request.RawBody != nil {
		read, err := io.ReadAll(request.RawBody)
		if err != nil {
			return nil, output.Internal(err)
		}
		replay = read
	}
	for attempt := 0; ; attempt++ {
		if replay != nil {
			request.RawBody = bytes.NewReader(replay)
		}
		httpRequest, err := c.build(ctx, request)
		if err != nil {
			return nil, err
		}
		c.debugRequest(httpRequest, request)
		response, err := c.httpClient().Do(httpRequest)
		if err != nil {
			return nil, c.networkError(err)
		}
		if response.StatusCode < 300 {
			c.debugResponse(response, nil)
			return response, nil
		}
		failure := c.responseError(response)
		if failure.Code != "rate_limited" || !canRetry || attempt > 0 || failure.RetryAfter > 60 {
			return nil, failure
		}
		if err := c.sleep(ctx, time.Duration(max(failure.RetryAfter, 1))*time.Second); err != nil {
			return nil, c.networkError(err)
		}
	}
}

func (c *Client) JSON(ctx context.Context, method string, path string, body any, out any) error {
	request := Request{Method: method, Path: path, Body: body}
	if method == http.MethodGet {
		request.Body = nil
	}
	return c.Call(ctx, request, out)
}

func (c *Client) Call(ctx context.Context, request Request, out any) error {
	response, err := c.Do(ctx, request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return c.networkError(err)
	}
	c.debugBody(response, data)
	if out == nil || len(data) == 0 {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return output.Fail("not_an_instance", "%s answered something that is not the expected JSON", c.host())
	}
	return nil
}

type problem struct {
	Code       string          `json:"code"`
	Message    string          `json:"message"`
	Status     int             `json:"status"`
	Path       any             `json:"path"`
	Issues     []any           `json:"issues"`
	Location   string          `json:"location"`
	RetryAfter int             `json:"retryAfter"`
	DocURL     string          `json:"docUrl"`
	NextStep   string          `json:"nextStep"`
	UpgradeURL string          `json:"upgradeUrl"`
	Request    json.RawMessage `json:"request"`
}

func (c *Client) responseError(response *http.Response) *output.Error {
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	c.debugResponse(response, data)
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		return movedError(c.Origin, response.Header.Get("Location"))
	}
	mediaType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	var body problem
	if (mediaType != "application/problem+json" && mediaType != "application/json") || json.Unmarshal(data, &body) != nil || body.Code == "" {
		return &output.Error{
			Code:    "not_an_instance",
			Message: fmt.Sprintf("%s answered %d %s", c.host(), response.StatusCode, http.StatusText(response.StatusCode)),
			Status:  response.StatusCode,
		}
	}
	failure := &output.Error{Code: body.Code, Message: body.Message, Status: response.StatusCode, Issues: body.Issues, Location: body.Location}
	if path, ok := body.Path.(string); ok {
		failure.Path = path
	}
	failure.RetryAfter = body.RetryAfter
	failure.Docs = body.DocURL
	failure.UpgradeURL = body.UpgradeURL
	failure.Request = body.Request
	if body.NextStep != "" {
		failure.Next = []output.Next{{Reason: body.NextStep, Step: body.NextStep}}
	}
	if seconds, err := strconv.Atoi(response.Header.Get("Retry-After")); err == nil {
		failure.RetryAfter = seconds
	}
	return failure
}

func movedError(origin string, location string) *output.Error {
	moved := location
	if parsed, err := url.Parse(location); err == nil && parsed.Host != "" {
		moved = parsed.Scheme + "://" + parsed.Host
	}
	return &output.Error{
		Code:     "not_an_instance",
		Message:  "the instance moved from " + origin + " to " + moved,
		Location: moved,
	}
}

var tokenPattern = regexp.MustCompile(`\b(mk_[a-z]+_)[A-Za-z0-9_\-]+`)

var hiddenFields = map[string]bool{"password": true, "token": true, "value": true, "secretValues": true, "privateKey": true, "secret": true}

var visibleSecretLikeFields = map[string]bool{"keyPrefix": true, "publicKey": true}

func isHiddenField(key string) bool {
	if hiddenFields[key] {
		return true
	}
	if visibleSecretLikeFields[key] {
		return false
	}
	for _, suffix := range []string{"Secret", "Key", "Token", "Password"} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	return false
}

type secretMatcher struct {
	method  string
	pattern *regexp.Regexp
	fields  []string
}

var secretMatchers = sync.OnceValue(func() []secretMatcher {
	document, err := LoadDocument()
	if err != nil {
		return nil
	}
	placeholder := regexp.MustCompile(`\\\{[^/]+\\\}`)
	matchers := []secretMatcher{}
	for _, operation := range document.Operations() {
		if len(operation.Secrets) == 0 {
			continue
		}
		pattern := placeholder.ReplaceAllString(regexp.QuoteMeta(operation.Path), "[^/]+")
		matchers = append(matchers, secretMatcher{method: operation.Method, pattern: regexp.MustCompile(pattern + "$"), fields: operation.Secrets})
	}
	return matchers
})

func secretFields(method string, path string) map[string]bool {
	fields := map[string]bool{}
	for _, matcher := range secretMatchers() {
		if matcher.method == strings.ToUpper(method) && matcher.pattern.MatchString(path) {
			for _, field := range matcher.fields {
				fields[field] = true
			}
		}
	}
	return fields
}

func hideValues(value any, secrets map[string]bool) any {
	switch typed := value.(type) {
	case map[string]any:
		for key, nested := range typed {
			if secrets[key] || isHiddenField(key) {
				typed[key] = "[hidden]"
				continue
			}
			typed[key] = hideValues(nested, secrets)
		}
		return typed
	case []any:
		for index, nested := range typed {
			typed[index] = hideValues(nested, secrets)
		}
		return typed
	}
	return value
}

func Redact(data []byte) string {
	return RedactFor("", "", data)
}

func RedactFor(method string, path string, data []byte) string {
	secrets := secretFields(method, path)
	var parsed any
	text := string(data)
	if json.Unmarshal(data, &parsed) == nil {
		encoded, _ := json.Marshal(hideValues(parsed, secrets))
		text = string(encoded)
	}
	return tokenPattern.ReplaceAllString(text, "${1}[hidden]")
}

func (c *Client) debugRequest(httpRequest *http.Request, request Request) {
	if c.Debug == nil {
		return
	}
	fmt.Fprintf(c.Debug, "> %s %s\n", httpRequest.Method, httpRequest.URL.String())
	for name, values := range httpRequest.Header {
		value := strings.Join(values, ", ")
		if name == "Authorization" {
			value = "Bearer [hidden]"
		}
		fmt.Fprintf(c.Debug, "> %s: %s\n", name, value)
	}
	if request.Body != nil {
		encoded, _ := json.Marshal(request.Body)
		fmt.Fprintf(c.Debug, "> %s\n", RedactFor(request.Method, httpRequest.URL.Path, encoded))
	}
}

func (c *Client) debugResponse(response *http.Response, body []byte) {
	if c.Debug == nil {
		return
	}
	fmt.Fprintf(c.Debug, "< %s\n", response.Status)
	if body != nil {
		c.debugBody(response, body)
	}
}

func (c *Client) debugBody(response *http.Response, body []byte) {
	if c.Debug == nil || len(body) == 0 {
		return
	}
	method, path := "", ""
	if response.Request != nil {
		method, path = response.Request.Method, response.Request.URL.Path
	}
	text := RedactFor(method, path, body)
	fmt.Fprintf(c.Debug, "< %s\n", text[:min(len(text), 64*1024)])
}

func (c *Client) WebSocketClient() *http.Client {
	transport := c.httpClient().Transport.(*http.Transport).Clone()
	transport.ForceAttemptHTTP2 = false
	transport.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
	transport.TLSClientConfig.NextProtos = []string{"http/1.1"}
	return &http.Client{Transport: transport, CheckRedirect: c.httpClient().CheckRedirect}
}

func (c *Client) WebSocketURL(path string) string {
	return "ws" + strings.TrimPrefix(c.Origin, "http") + path
}

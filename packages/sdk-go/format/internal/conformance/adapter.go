package conformance

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"

	"marquekey.com/go/format"
)

type outcome map[string]any

type input map[string]json.RawMessage

var errConfig = &format.Error{Code: format.ErrInvalidConfig}

func (in input) has(name string) bool {
	_, ok := in[name]
	return ok
}

func isNull(raw json.RawMessage) bool {
	return string(bytes.TrimSpace(raw)) == "null"
}

func (in input) text(name string) (string, bool) {
	var value string
	raw, ok := in[name]
	if !ok || isNull(raw) || json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func inputCounter(raw json.RawMessage) int64 {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '-' && (trimmed[0] < '0' || trimmed[0] > '9') {
		return -1
	}
	var number json.Number
	if json.Unmarshal(trimmed, &number) != nil {
		return -1
	}
	value, err := number.Float64()
	if err != nil || value != math.Trunc(value) || value < 0 || value > 1<<53-1 {
		return -1
	}
	return int64(value)
}

func (in input) now() int64 {
	return inputCounter(in["now"])
}

func (in input) texts(name string) ([]string, bool) {
	var values []string
	raw, ok := in[name]
	if !ok {
		return nil, true
	}
	if json.Unmarshal(raw, &values) != nil || values == nil {
		return nil, false
	}
	return values, true
}

func (in input) flag(name string) (bool, bool) {
	raw, ok := in[name]
	if !ok {
		return false, true
	}
	var value bool
	return value, !isNull(raw) && json.Unmarshal(raw, &value) == nil
}

func jsText(raw json.RawMessage, present bool) string {
	if !present {
		return "undefined"
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&value) != nil {
		return ""
	}
	return jsTextOf(value)
}

func jsTextOf(value any) string {
	switch typed := value.(type) {
	case nil:
		return "null"
	case string:
		return typed
	case bool:
		return strconv.FormatBool(typed)
	case json.Number:
		number, err := typed.Float64()
		if err != nil {
			return "Infinity"
		}
		return jsNumber(number)
	case []any:
		parts := make([]string, len(typed))
		for i, entry := range typed {
			if entry != nil {
				parts[i] = jsTextOf(entry)
			}
		}
		return strings.Join(parts, ",")
	}
	return "[object Object]"
}

func decodeState(raw json.RawMessage) (format.State, bool) {
	var members map[string]json.RawMessage
	if json.Unmarshal(raw, &members) != nil || members == nil {
		return format.State{}, false
	}
	state := format.State{MaxIat: -1}
	if value, ok := members["maxIat"]; ok {
		state.MaxIat = inputCounter(value)
	}
	if value, ok := members["maxSeenNow"]; ok {
		state.MaxSeenNow = inputCounter(value)
	}
	var ok bool
	if state.MaxIatBySub, ok = decodeCounters(members["maxIatBySub"], false); !ok {
		return state, false
	}
	if state.MaxPubByChannelName, ok = decodeCounters(members["maxPubByChannelName"], true); !ok {
		return state, false
	}
	if state.Revocations, ok = decodeRevocations(members["revocations"]); !ok {
		return state, false
	}
	if raw, present := members["recentReqs"]; present {
		if json.Unmarshal(raw, &state.RecentReqs) != nil || state.RecentReqs == nil {
			return state, false
		}
	}
	return state, true
}

func decodeCounters(raw json.RawMessage, optional bool) (map[string]int64, bool) {
	if raw == nil {
		return map[string]int64{}, optional
	}
	var members map[string]json.RawMessage
	if json.Unmarshal(raw, &members) != nil || members == nil {
		return nil, false
	}
	counters := make(map[string]int64, len(members))
	for key, value := range members {
		counters[key] = inputCounter(value)
	}
	return counters, true
}

func decodeRevocations(raw json.RawMessage) (map[string]format.StoredRevocation, bool) {
	if raw == nil {
		return map[string]format.StoredRevocation{}, true
	}
	var members map[string]map[string]json.RawMessage
	if json.Unmarshal(raw, &members) != nil || members == nil {
		return nil, false
	}
	revocations := make(map[string]format.StoredRevocation, len(members))
	for kid, entry := range members {
		var token string
		if entry == nil || json.Unmarshal(entry["token"], &token) != nil {
			return nil, false
		}
		revocations[kid] = format.StoredRevocation{Seq: inputCounter(entry["seq"]), Token: token}
	}
	return revocations, true
}

func sortedText[T ~string](values []T) []string {
	out := make([]string, len(values))
	for i, value := range values {
		out[i] = string(value)
	}
	slices.Sort(out)
	return out
}

func stateOutcome(state format.State) outcome {
	return outcome{
		"maxIat":              state.MaxIat,
		"maxSeenNow":          state.MaxSeenNow,
		"revocations":         state.Revocations,
		"maxIatBySub":         state.MaxIatBySub,
		"maxPubByChannelName": state.MaxPubByChannelName,
		"recentReqs":          state.RecentReqs,
	}
}

func bundleOptions(in input) (format.BundleOptions, error) {
	var options format.BundleOptions
	var ok bool
	options.Product, _ = in.text("product")
	if options.Roots, ok = in.texts("roots"); !ok || !in.has("roots") {
		return options, errConfig
	}
	if in.has("instance") {
		if options.Instance, ok = in.text("instance"); !ok || options.Instance == "" {
			return options, errConfig
		}
	}
	if in.has("devRoot") {
		if options.DevRoot, ok = in.text("devRoot"); !ok || options.DevRoot == "" {
			options.DevRoot = "\x00"
		}
	}
	if options.RevokedIssuers, ok = in.texts("revokedIssuers"); !ok {
		return options, errConfig
	}
	options.Now = in.now()
	if in.has("state") && !isNull(in["state"]) {
		if options.State, ok = decodeState(in["state"]); !ok {
			return options, errConfig
		}
	}
	if options.Installed, ok = in.flag("installed"); !ok {
		return options, errConfig
	}
	if options.FromFile, ok = in.flag("fromFile"); !ok {
		return options, errConfig
	}
	return options, nil
}

func bundleOutcome(in input) (outcome, error) {
	options, err := bundleOptions(in)
	if err != nil {
		return nil, err
	}
	bundle, _ := in.text("bundle")
	leafTyp, _ := in.text("leafTyp")
	switch leafTyp {
	case format.TypLicense:
		verified, err := format.VerifyBundle(bundle, options)
		if err != nil {
			return nil, err
		}
		return statusOutcome(verified.Verification, outcome{
			"features": sortedText(verified.Features),
			"limits":   verified.Limits,
			"plan":     verified.License.Plan,
			"sub":      verified.License.Sub,
			"exp":      verified.License.Exp,
		}), nil
	case format.TypArtifactManifest:
		verified, err := format.VerifyArtifactManifestBundle(bundle, options)
		if err != nil {
			return nil, err
		}
		return statusOutcome(verified.Verification, outcome{
			"features": nil,
			"limits":   nil,
			"plan":     nil,
			"sub":      verified.Manifest.Sub,
			"exp":      verified.Manifest.Exp,
		}), nil
	}
	return nil, errConfig
}

func statusOutcome(verification format.Verification, entitlements outcome) outcome {
	result := outcome{
		"result":     string(verification.Status),
		"graceUntil": verification.GraceUntil,
		"warnings":   sortedText(verification.Warnings),
		"state":      stateOutcome(verification.State),
	}
	if verification.Status == format.StatusExpired {
		result["reason"] = string(verification.Reason)
	}
	for key, value := range entitlements {
		result[key] = value
	}
	return result
}

func (in input) mode(name string) format.Mode {
	if !in.has(name) {
		return ""
	}
	if text, ok := in.text(name); ok && text != "" {
		return format.Mode(text)
	}
	return "\x00"
}

func (in input) activation() *format.ActivationState {
	if !in.has("activation") {
		return nil
	}
	var members map[string]json.RawMessage
	if json.Unmarshal(in["activation"], &members) != nil {
		return &format.ActivationState{Epoch: -1, LastIat: -1}
	}
	return &format.ActivationState{Epoch: inputCounter(members["epoch"]), LastIat: inputCounter(members["lastIat"])}
}

func requestOutcome(in input) (outcome, error) {
	typ, _ := in.text("typ")
	token, _ := in.text("token")
	product, _ := in.text("product")
	channel, _ := in.text("channel")
	now := in.now()
	seenHashes, validHashes := in.texts("seenHashes")
	if !validHashes && typ != format.TypTrialRequest {
		return nil, errConfig
	}
	var err error
	switch typ {
	case format.TypActivationRequest:
		_, err = format.VerifyActivationRequest(token, format.ActivationRequestOptions{Product: product, Mode: in.mode("mod"), Channel: format.RequestChannel(channel), Now: now, SeenHashes: seenHashes, Activation: in.activation()})
	case format.TypRefreshRequest:
		_, err = format.VerifyRefreshRequest(token, format.RefreshRequestOptions{Product: product, Channel: format.RequestChannel(channel), Now: now, SeenHashes: seenHashes, Activation: in.activation()})
	case format.TypDeactivationRequest:
		_, err = format.VerifyDeactivationRequest(token, format.DeactivationRequestOptions{Product: product, Channel: format.RequestChannel(channel), Now: now, SeenHashes: seenHashes})
	case format.TypTrialRequest:
		_, err = format.VerifyTrialRequest(token, format.TrialRequestOptions{Product: product, Now: now})
	case format.TypTrialClaim:
		_, err = format.VerifyTrialClaim(token, format.TrialClaimOptions{Product: product, Now: now, SeenHashes: seenHashes})
	case format.TypIssuerRequest:
		_, err = format.VerifyIssuerRequest(token, format.IssuerRequestOptions{Product: product, Mode: in.mode("mod"), Now: now, SeenHashes: seenHashes})
	default:
		return nil, errConfig
	}
	if err != nil {
		return nil, err
	}
	return outcome{"result": "ok"}, nil
}

func canonOutcome(in input) (outcome, error) {
	var jwk format.JWK
	if raw, ok := in["jwk"]; ok {
		_ = json.Unmarshal(raw, &jwk)
	}
	headers := map[string][]string{}
	for header, name := range map[string]string{
		format.HeaderInstanceKey:       "jkt",
		format.HeaderInstanceLicense:   "license",
		format.HeaderInstanceNonce:     "nonce",
		format.HeaderInstanceSignature: "signature",
	} {
		if value, ok := in.text(name); ok {
			headers[header] = []string{value}
		}
	}
	timestamp, hasTimestamp := in["timestamp"]
	epoch, hasEpoch := in["epoch"]
	headers[format.HeaderInstanceTimestamp] = []string{jsText(timestamp, hasTimestamp)}
	headers[format.HeaderInstanceEpoch] = []string{jsText(epoch, hasEpoch)}
	now := inputCounter(timestamp)
	method, _ := in.text("method")
	target, _ := in.text("target")
	body, _ := in.text("body")
	_, err := format.VerifyInstanceRequest(format.VerifyInstanceRequestInput{Method: method, URL: target, Body: []byte(body), Headers: headers, JWK: jwk, Now: now})
	if err != nil {
		return nil, err
	}
	return outcome{"result": "ok"}, nil
}

func compositeOutcome(in input) (outcome, error) {
	if alg, _ := in.text("alg"); alg != format.CompositeAlgorithm {
		return nil, &format.Error{Code: format.ErrUnsupportedAlg}
	}
	var jwk format.JWK
	if raw, ok := in["jwk"]; ok {
		_ = json.Unmarshal(raw, &jwk)
	}
	if _, err := jwk.PublicKey(); err != nil {
		return nil, err
	}
	text, _ := in.text("message")
	message, ok := decodeBase64url(text)
	if !ok {
		return nil, &format.Error{Code: format.ErrMalformed}
	}
	domain, _ := in.text("domain")
	signature, _ := in.text("signature")
	if err := format.Verify(jwk.Pub, format.Domain(domain), message, signature); err != nil {
		return nil, err
	}
	return outcome{"result": "valid"}, nil
}

func decodeBase64url(text string) ([]byte, bool) {
	if strings.ContainsFunc(text, func(r rune) bool {
		return !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) {
		return nil, false
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(text)
	return data, err == nil
}

func revocationOutcome(in input) (outcome, error) {
	token, ok := in.text("token")
	if !ok {
		return nil, errConfig
	}
	roots, ok := in.texts("roots")
	if !ok || !in.has("roots") {
		return nil, errConfig
	}
	product, _ := in.text("product")
	mod, _ := in.text("mod")
	revocations := map[string]format.StoredRevocation{}
	if raw, present := in["state"]; present && !isNull(raw) {
		var state map[string]json.RawMessage
		if json.Unmarshal(raw, &state) != nil || state == nil {
			return nil, errConfig
		}
		if revocations, ok = decodeRevocations(state["revocations"]); !ok {
			return nil, errConfig
		}
	}
	verified, err := format.VerifyRevocationList(token, format.RevocationListOptions{Product: product, Roots: roots, Mod: format.Mode(mod), Revocations: revocations})
	if err != nil {
		return nil, err
	}
	return outcome{
		"result":   "ok",
		"revoked":  sortedText(verified.Revoked),
		"warnings": sortedText(verified.Warnings),
		"state":    outcome{"revocations": verified.Revocations},
	}, nil
}

func outcomeOf(kind string, in input) outcome {
	handlers := map[string]func(input) (outcome, error){
		"bundle":     bundleOutcome,
		"request":    requestOutcome,
		"canon":      canonOutcome,
		"revocation": revocationOutcome,
		"composite":  compositeOutcome,
	}
	handler, ok := handlers[kind]
	if !ok || in == nil {
		return errorOutcome(errConfig)
	}
	result, err := handler(in)
	if err != nil {
		return errorOutcome(err)
	}
	return result
}

func errorOutcome(err error) outcome {
	var formatErr *format.Error
	if !errors.As(err, &formatErr) {
		return outcome{"result": "crash", "message": err.Error()}
	}
	failure := outcome{"result": "error", "code": string(formatErr.Code)}
	if formatErr.Cause != "" {
		failure["cause"] = string(formatErr.Cause)
	}
	return failure
}

var lineSeparators = strings.NewReplacer("\u2028", "\\u2028", "\u2029", "\\u2029")

func answer(line []byte) []byte {
	var request map[string]json.RawMessage
	if json.Unmarshal(line, &request) != nil || request == nil {
		body, _ := json.Marshal(errorOutcome(errConfig))
		return body
	}
	var kind string
	if raw, ok := request["kind"]; !ok || isNull(raw) || json.Unmarshal(raw, &kind) != nil {
		kind = ""
	}
	var in input
	if json.Unmarshal(request["input"], &in) != nil {
		in = nil
	}
	body, _ := json.Marshal(outcomeOf(kind, in))
	id, hasID := request["id"]
	if !hasID {
		return body
	}
	reply := append([]byte(`{"id":`), bytes.TrimSpace(id)...)
	if len(body) > 2 {
		reply = append(append(reply, ','), body[1:]...)
	} else {
		reply = append(reply, '}')
	}
	return []byte(lineSeparators.Replace(string(reply)))
}

func isBlank(line []byte) bool {
	return len(bytes.Trim(line, " \t\r\n")) == 0
}

func ServeAdapter(stdin io.Reader, stdout io.Writer) error {
	reader := bufio.NewReader(stdin)
	writer := bufio.NewWriter(stdout)
	for {
		line, readErr := reader.ReadBytes('\n')
		if !isBlank(line) {
			reply := answer(bytes.TrimSuffix(bytes.TrimSuffix(line, []byte("\n")), []byte("\r")))
			if _, err := writer.Write(append(reply, '\n')); err != nil {
				return err
			}
			if err := writer.Flush(); err != nil {
				return err
			}
		}
		if errors.Is(readErr, io.EOF) {
			return nil
		}
		if readErr != nil {
			return readErr
		}
	}
}

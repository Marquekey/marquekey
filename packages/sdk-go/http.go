package marquekey

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	refreshResponseBytes = 512 << 10
	bundleMaxBytes       = 196608
	jwsMaxBytes          = 65536
	reasonMaxLength      = 64
	docURLBase           = "https://docs.marquekey.com/errors/"
)

var (
	errorCodePattern    = regexp.MustCompile(`^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*)?$`)
	activationIDPattern = regexp.MustCompile(`^act_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	httpClient          = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

type reply struct {
	status int
	body   []byte
}

type destination struct {
	src        string
	timeout    time.Duration
	graceUntil int64
}

type activated struct {
	activationID string
	bundle       string
	renewAfter   int64
}

type checkIn struct {
	serverStatus string
	reason       string
	bundle       string
	changed      bool
	renewAfter   int64
	serverEpoch  int64
	revocation   string
}

func (c checkIn) confirmsEpoch() bool {
	switch c.serverStatus {
	case serverStatusActive:
		return c.reason == "" || c.reason == string(codeLeaseNotFound)
	case serverStatusSuspended:
		return true
	case serverStatusEnded:
		return c.reason == serverReasonContractEnded
	}
	return false
}

const artifactNotLicensed = "artifact_not_licensed"

type problemBody struct {
	Code       string  `json:"code"`
	Message    string  `json:"message"`
	DocURL     string  `json:"docUrl"`
	NextStep   string  `json:"nextStep"`
	Missing    string  `json:"missing"`
	UpgradeURL *string `json:"upgradeUrl"`
}

func serverError(status int) error {
	return sdkError(CodeServerError, map[string]string{"status": strconv.Itoa(status)}, status)
}

func networkError(dest destination, cause error) error {
	values := map[string]string{"src": dest.src}
	if dest.graceUntil != 0 {
		values["graceUntil"] = isoOf(dest.graceUntil)
	}
	result := sdkError(CodeNetworkError, values, 0)
	result.err = cause
	return result
}

func isoOf(seconds int64) string {
	return time.Unix(seconds, 0).UTC().Format("2006-01-02T15:04:05.000Z")
}

func send(ctx context.Context, method string, url string, headers map[string]string, body []byte, dest destination) (reply, error) {
	ctx, cancel := context.WithTimeout(ctx, dest.timeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	request, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return reply{}, networkError(dest, err)
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response, err := httpClient.Do(request)
	if err != nil {
		return reply{}, networkError(dest, err)
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 && response.StatusCode < 400 || response.ContentLength > refreshResponseBytes {
		return reply{}, serverError(response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, refreshResponseBytes+1))
	if err != nil {
		return reply{}, networkError(dest, err)
	}
	if len(data) > refreshResponseBytes {
		return reply{}, serverError(response.StatusCode)
	}
	return reply{status: response.StatusCode, body: data}, nil
}

func problemOf(answer reply) (*Error, bool) {
	var problem problemBody
	if json.Unmarshal(answer.body, &problem) != nil || !errorCodePattern.MatchString(problem.Code) || problem.Message == "" ||
		problem.NextStep == "" || !strings.HasPrefix(problem.DocURL, docURLBase) {
		return nil, false
	}
	result := &Error{
		Code:     ErrorCode(problem.Code),
		Status:   answer.status,
		Message:  problem.Message,
		NextStep: problem.NextStep,
		DocURL:   problem.DocURL,
	}
	if problem.Code == artifactNotLicensed {
		result.Missing = problem.Missing
		if problem.UpgradeURL != nil {
			result.UpgradeURL = *problem.UpgradeURL
		}
	}
	return result, true
}

func rejection(answer reply) error {
	if problem, ok := problemOf(answer); ok {
		return problem
	}
	return serverError(answer.status)
}

func timestampOf(text *string) (int64, bool) {
	if text == nil {
		return 0, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, *text)
	if err != nil || !strings.Contains(*text, "T") {
		return 0, false
	}
	seconds := parsed.Unix()
	return seconds, isCounter(seconds)
}

func isBundle(text *string) bool {
	return text != nil && len(*text) > 0 && len(*text) <= bundleMaxBytes
}

func readActivated(answer reply) (activated, error) {
	var body struct {
		ActivationID *string `json:"activationId"`
		Bundle       *string `json:"bundle"`
		RenewAfter   *string `json:"renewAfter"`
		ServerTime   *string `json:"serverTime"`
	}
	if json.Unmarshal(answer.body, &body) != nil || body.ActivationID == nil || !activationIDPattern.MatchString(*body.ActivationID) || !isBundle(body.Bundle) {
		return activated{}, serverError(answer.status)
	}
	renewAfter, isRenewal := timestampOf(body.RenewAfter)
	if _, isTime := timestampOf(body.ServerTime); !isRenewal || !isTime {
		return activated{}, serverError(answer.status)
	}
	return activated{activationID: *body.ActivationID, bundle: *body.Bundle, renewAfter: renewAfter}, nil
}

func readCheckIn(answer reply, kind string) (checkIn, error) {
	var body struct {
		ServerStatus *string `json:"serverStatus"`
		Reason       *string `json:"reason"`
		Bundle       *string `json:"bundle"`
		Changed      *bool   `json:"changed"`
		RenewAfter   *string `json:"renewAfter"`
		ServerTime   *string `json:"serverTime"`
		ServerEpoch  *int64  `json:"serverEpoch"`
		Revocation   *string `json:"revocation"`
	}
	invalid := serverError(answer.status)
	if json.Unmarshal(answer.body, &body) != nil || body.ServerStatus == nil || !slices.Contains(serverStatuses, *body.ServerStatus) || body.Changed == nil {
		return checkIn{}, invalid
	}
	renewAfter, isRenewal := timestampOf(body.RenewAfter)
	if _, isTime := timestampOf(body.ServerTime); !isRenewal || !isTime {
		return checkIn{}, invalid
	}
	result := checkIn{serverStatus: *body.ServerStatus, changed: *body.Changed, renewAfter: renewAfter}
	if body.Reason != nil {
		if len([]rune(*body.Reason)) > reasonMaxLength {
			return checkIn{}, invalid
		}
		result.reason = *body.Reason
	}
	if body.ServerEpoch != nil {
		if !isCounter(*body.ServerEpoch) {
			return checkIn{}, invalid
		}
		result.serverEpoch = *body.ServerEpoch
	}
	if body.Revocation != nil {
		if len(*body.Revocation) == 0 || len(*body.Revocation) > jwsMaxBytes {
			return checkIn{}, invalid
		}
		result.revocation = *body.Revocation
	}
	if kind == routeRefresh && body.Bundle != nil {
		if !isBundle(body.Bundle) {
			return checkIn{}, invalid
		}
		result.bundle = *body.Bundle
	}
	return result, nil
}

func skewedServerTime(answer reply) (int64, bool) {
	if answer.status != http.StatusUnauthorized {
		return 0, false
	}
	var body struct {
		ServerTime *string `json:"serverTime"`
	}
	problem, ok := problemOf(answer)
	if !ok || problem.Code != CodeClockSkew || json.Unmarshal(answer.body, &body) != nil {
		return 0, false
	}
	return timestampOf(body.ServerTime)
}

func isTransient(err error) bool {
	var known *Error
	if !errors.As(err, &known) {
		return false
	}
	return known.Code == CodeNetworkError || known.Status == http.StatusTooManyRequests || known.Status >= 500
}

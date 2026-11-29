package server

import (
	"errors"
	"net/http"

	"marquekey.com/go/format"
)

const docURLBase = "https://docs.marquekey.com/errors/"

type problemEntry struct {
	status   int
	message  string
	nextStep string
}

var problems = map[string]problemEntry{
	"invalid_request":        {http.StatusBadRequest, "The request is not valid", "Check the fields named in the detail and send the request again"},
	"not_found":              {http.StatusNotFound, "The resource does not exist", "Check the id, the mode and the product of the request"},
	"invalid_license_key":    {http.StatusUnauthorized, "The license key does not exist or was rotated", "Use the current key of the license, or ask the vendor for a new one"},
	"invalid_signature":      {http.StatusUnauthorized, "The signature of the request is not valid", "Check the clock of the instance and sign the request again"},
	"clock_skew":             {http.StatusUnauthorized, "The clock of the instance differs too much from the server", "Fix the clock, or sign again once using serverTime"},
	"replayed_request":       {http.StatusUnauthorized, "This request was already received", "Send a new request with a fresh nonce"},
	"activation_not_found":   {http.StatusNotFound, "The activation does not exist", "Activate the instance again"},
	"instance_limit_reached": {http.StatusConflict, "The license already has all its activations in use", "Deactivate an instance, or ask the vendor for more"},
	"epoch_conflict":         {http.StatusConflict, "The license is active on another installation of this instance", "Confirm the takeover to move the activation here"},
	"unknown_product":        {http.StatusUnprocessableEntity, "The product does not exist or does not match the license", "Check the product slug and the public key configured in the app"},
	"internal_error":         {http.StatusInternalServerError, "Something went wrong on the server", "Try again; if it keeps failing, contact the operator of the instance"},
	"service_unavailable":    {http.StatusServiceUnavailable, "The server is not ready", "Wait a moment and try again; the operator can check the database and the migrations"},
}

type reply struct {
	status int
	body   any
}

func problem(code string, now int64) reply {
	entry := problems[code]
	body := map[string]any{"code": code, "message": entry.message, "nextStep": entry.nextStep, "docUrl": docURLBase + code}
	if entry.status == http.StatusUnauthorized {
		body["serverTime"] = timestamp(now)
	}
	return reply{status: entry.status, body: body}
}

var rejections = map[format.ErrorCode]string{
	format.ErrClockSkew:       "clock_skew",
	format.ErrExpiredRequest:  "clock_skew",
	format.ErrReplayedRequest: "replayed_request",
	format.ErrBadSignature:    "invalid_signature",
	format.ErrWrongAudience:   "unknown_product",
}

func rejected(err error, now int64) reply {
	var formatErr *format.Error
	if errors.As(err, &formatErr) {
		if code, ok := rejections[formatErr.Code]; ok {
			return problem(code, now)
		}
		return problem("invalid_request", now)
	}
	return problem("internal_error", now)
}

package marquekey

import (
	"maps"
	"slices"

	"marquekey.com/go/format"
)

const (
	offlineActivation   = "activation"
	offlineRefresh      = "refresh"
	offlineDeactivation = "deactivation"
)

type offlineInput struct {
	kind     string
	takeover bool
	key      format.CreateRequestInput
	mode     format.Mode
	usage    map[string]int64
	version  string
	lkh      string
	epoch    int64
	target   *signedTarget
}

func createOfflineRequest(input offlineInput) (format.CreatedRequest, error) {
	report := format.InstanceReport{Version: input.version}
	if len(input.usage) > 0 {
		report.Usage = maps.Clone(input.usage)
	}
	switch input.kind {
	case offlineActivation:
		if input.lkh == "" {
			return format.CreatedRequest{}, invalidConfig("kind", nil)
		}
		request := format.CreateActivationRequestInput{
			CreateRequestInput: input.key,
			Mode:               input.mode,
			Credential:         format.LicenseCredential{LicenseKeyHash: input.lkh},
			Epoch:              input.epoch,
			Takeover:           input.takeover,
			InstanceReport:     report,
		}
		return format.CreateActivationRequest(request)
	case offlineRefresh:
		if input.target == nil {
			return format.CreatedRequest{}, invalidConfig("kind", nil)
		}
		request := format.CreateRefreshRequestInput{
			CreateRequestInput: input.key,
			Sub:                input.target.Sub,
			Epoch:              input.epoch,
			Takeover:           input.takeover,
			InstanceReport:     report,
		}
		return format.CreateRefreshRequest(request)
	case offlineDeactivation:
		if input.target == nil {
			return format.CreatedRequest{}, invalidConfig("kind", nil)
		}
		return format.CreateDeactivationRequest(format.CreateDeactivationRequestInput{
			CreateRequestInput: input.key,
			Sub:                input.target.Sub,
			Epoch:              input.target.Epoch,
		})
	}
	return format.CreatedRequest{}, invalidConfig("kind", nil)
}

func withRequest(saved *savedState, fingerprint string, lkh string) *savedState {
	next := saved.clone()
	recent := append(slices.DeleteFunc(next.Memory.RecentReqs, func(request string) bool { return request == fingerprint }), fingerprint)
	next.Memory.RecentReqs = recent[max(0, len(recent)-format.RecentReqsMax):]
	keys := map[string]string{}
	maps.Copy(keys, next.RequestKeys)
	if lkh != "" {
		keys[fingerprint] = lkh
	}
	maps.DeleteFunc(keys, func(request string, _ string) bool { return !slices.Contains(next.Memory.RecentReqs, request) })
	next.RequestKeys = keys
	return next
}

func withInstalledFile(saved *savedState, document *verified, text string, previous *accepted) *savedState {
	next := saved.clone()
	next.remember(document.state)
	claims := document.claims
	isSameLicense := previous == nil || previous.claims.Sub == claims.Sub
	requested := ""
	if claims.Req != "" {
		requested = saved.RequestKeys[claims.Req]
		next.ServerStatus, next.ServerReason, next.ServerEpoch = serverStatusActive, "", 0
		next.Paused = false
	}
	next.Bundle = text
	switch {
	case requested != "":
		next.Lkh = requested
	case !isSameLicense:
		next.Lkh = ""
	}
	if !isSameLicense {
		next.ActivationID = ""
	}
	return withPending(next, previous, claims.Sub, saved.Epoch)
}

func targetOf(document *accepted, epoch int64) signedTarget {
	return signedTarget{Sub: document.claims.Sub, Src: document.claims.Src, Epoch: epoch}
}

func withoutPending(saved *savedState, sub string) *savedState {
	next := saved.clone()
	next.PendingDeactivation = slices.DeleteFunc(next.PendingDeactivation, func(pending signedTarget) bool { return pending.Sub == sub })
	if len(next.PendingDeactivation) == 0 {
		next.PendingDeactivation = nil
	}
	return next
}

func withPending(saved *savedState, previous *accepted, sub string, epoch int64) *savedState {
	kept := withoutPending(saved, sub)
	if previous == nil || previous.claims.Sub == sub {
		return kept
	}
	entry := targetOf(previous, epoch)
	others := withoutPending(kept, entry.Sub).PendingDeactivation
	others = others[max(0, len(others)-(pendingDeactivationsMax-1)):]
	kept.PendingDeactivation = append(slices.Clone(others), entry)
	return kept
}

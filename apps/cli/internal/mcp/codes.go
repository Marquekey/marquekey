package mcp

import (
	"slices"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const (
	CategoryInternal     = "internal"
	CategoryUsage        = "usage"
	CategoryAuth         = "auth"
	CategoryPermission   = "permission"
	CategoryNotFound     = "not_found"
	CategoryConflict     = "conflict"
	CategoryInvalid      = "invalid"
	CategoryUnreachable  = "unreachable"
	CategoryIncompatible = "incompatible"
	CategoryFailed       = "failed"
)

var ownCodes = map[string]string{
	"confirmation_expired":           CategoryConflict,
	"confirmation_mismatch":          CategoryUsage,
	"declined":                       CategoryConflict,
	"human_confirmation_required":    CategoryUsage,
	"invalid_arguments":              CategoryUsage,
	"live_writes_disabled":           CategoryPermission,
	"not_found":                      CategoryNotFound,
	"operation_not_available_in_mcp": CategoryUsage,
	"server_restart_required":        CategoryIncompatible,
	"panel_session_required":         CategoryAuth,
}

var categoryByExit = map[int]string{
	1:   CategoryInternal,
	2:   CategoryUsage,
	3:   CategoryAuth,
	4:   CategoryPermission,
	5:   CategoryNotFound,
	6:   CategoryConflict,
	7:   CategoryInvalid,
	8:   CategoryUnreachable,
	9:   CategoryIncompatible,
	10:  CategoryFailed,
	11:  CategoryFailed,
	12:  CategoryFailed,
	130: CategoryInternal,
}

func CategoryOf(code string, status int) string {
	if category, ok := ownCodes[code]; ok {
		return category
	}
	return categoryByExit[output.ExitCodeFor(code, status)]
}

type CodeInfo struct {
	Code     string `json:"code"`
	Category string `json:"category,omitempty"`
	Kind     string `json:"kind"`
}

var notices = map[string]string{
	"preview": "status", "response_truncated": "warning", "limit_clamped": "warning", "operation_excluded": "warning",
	"credential_expiring": "warning", "document_unavailable": "warning", "request_logs_unavailable": "warning",
}

func Codes() []CodeInfo {
	codes := []CodeInfo{}
	for code, category := range ownCodes {
		codes = append(codes, CodeInfo{Code: code, Category: category, Kind: "error"})
	}
	for code, kind := range notices {
		codes = append(codes, CodeInfo{Code: code, Kind: kind})
	}
	slices.SortFunc(codes, func(a, b CodeInfo) int { return strings.Compare(a.Code, b.Code) })
	return codes
}

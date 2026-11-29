package mcp

import (
	"encoding/json"
	"fmt"
	"time"
	"unicode/utf8"
)

const (
	MaxResponseBytes     = 16 * 1024
	DefaultListSize      = 20
	MaxListLimit         = 100
	MaxReadPages         = 5
	MaxErrorText         = 1000
	MaxSummaryText       = 200
	ConfirmationLifetime = 10 * time.Minute
	ToolBudgetTokens     = 5200
	CharactersPerToken   = 4
	CredentialWarnDays   = 14
	ExplainEventLimit    = 50
	ExplainEvidenceItems = 10
)

func Clip(text string, max int) string {
	if utf8.RuneCountInString(text) <= max {
		return text
	}
	runes := []rune(text)
	return string(runes[:max-1]) + "…"
}

func ClampLimit(value int, max int, name string, warnings *[]Warning) int {
	if value <= max {
		return value
	}
	*warnings = append(*warnings, Warning{
		Code:    "limit_clamped",
		Message: fmt.Sprintf("%s is at most %d; returned %d", name, max, max),
		Path:    name,
	})
	return max
}

func Fit(envelope *Envelope, max int) []byte {
	data, _ := json.Marshal(envelope)
	if len(data) <= max || envelope.Result == nil {
		return data
	}
	var result map[string]any
	raw, _ := json.Marshal(envelope.Result)
	if json.Unmarshal(raw, &result) != nil {
		result = map[string]any{}
	}
	holder, name, list, size := result, "", []any(nil), 0
	for _, candidate := range nestedMaps(result) {
		for key, value := range candidate {
			items, ok := value.([]any)
			if !ok {
				continue
			}
			if encoded, _ := json.Marshal(items); len(encoded) > size {
				holder, name, list, size = candidate, key, items, len(encoded)
			}
		}
	}
	omitted, _ := result["omitted"].(float64)
	envelope.Warnings = append(envelope.Warnings, Warning{
		Code:    "response_truncated",
		Message: fmt.Sprintf("the response was cut to %d KB and nextCursor does not bring back what was cut; ask for less with fields or a smaller limit", max/1024),
	})
	envelope.Result = result
	render := func(keep int) []byte {
		if name != "" {
			holder[name] = list[:keep]
		}
		result["truncated"] = true
		result["omitted"] = int(omitted) + len(list) - keep
		encoded, _ := json.Marshal(envelope)
		return encoded
	}
	if keep := largestFit(len(list), func(keep int) bool { return len(render(keep)) <= max }); keep >= 0 {
		return render(keep)
	}
	envelope.Result = map[string]any{"truncated": true, "omitted": int(omitted) + len(list)}
	data, _ = json.Marshal(envelope)
	return data
}

func largestFit(total int, fits func(keep int) bool) int {
	low, high, best := 0, total, -1
	for low <= high {
		middle := (low + high) / 2
		if fits(middle) {
			best, low = middle, middle+1
			continue
		}
		high = middle - 1
	}
	return best
}

func nestedMaps(root map[string]any) []map[string]any {
	maps := []map[string]any{root}
	for _, value := range root {
		if nested, ok := value.(map[string]any); ok {
			maps = append(maps, nestedMaps(nested)...)
		}
	}
	return maps
}

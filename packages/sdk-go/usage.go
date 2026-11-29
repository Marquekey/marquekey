package marquekey

import "marquekey.com/go/format"

func addUsage(usage map[string]int64, counters map[string]int64) {
	for key, value := range counters {
		_, isKnown := usage[key]
		isRoom := isKnown || len(usage) < format.UsageKeysMax
		if format.IsLimitKey(key) && isCounter(value) && isRoom {
			usage[key] = value
		}
	}
}

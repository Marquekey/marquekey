package marquekey

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

const maxSafeInteger = 1<<53 - 1

func plainNumberOf(number json.Number) any {
	lexeme := number.String()
	if !strings.ContainsAny(lexeme, ".eE") {
		value, err := strconv.ParseInt(lexeme, 10, 64)
		if err != nil || value > maxSafeInteger || value < -maxSafeInteger {
			return lexeme
		}
		return float64(value)
	}
	value, err := strconv.ParseFloat(lexeme, 64)
	if err != nil {
		return lexeme
	}
	return value
}

func withPlainNumbers(value any) any {
	switch typed := value.(type) {
	case json.Number:
		return plainNumberOf(typed)
	case []any:
		for index, entry := range typed {
			typed[index] = withPlainNumbers(entry)
		}
	case map[string]any:
		for key, entry := range typed {
			typed[key] = withPlainNumbers(entry)
		}
	}
	return value
}

func decodeMetadata(raw []byte, v any) error {
	switch target := v.(type) {
	case *any:
		plain, err := plainMetadata(raw)
		*target = plain
		return err
	case *map[string]any:
		plain, err := plainMetadata(raw)
		object, _ := plain.(map[string]any)
		*target = object
		return err
	}
	return json.Unmarshal(raw, v)
}

func plainMetadata(raw []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	return withPlainNumbers(value), nil
}

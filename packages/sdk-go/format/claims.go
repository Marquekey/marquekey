package format

import "regexp"

type absentClaim struct{}

func (o *jsonObject) claim(name string) any {
	if value, ok := o.members[name]; ok {
		return value
	}
	return absentClaim{}
}

func readObject(value any) (*jsonObject, error) {
	if object, ok := value.(*jsonObject); ok {
		return object, nil
	}
	return nil, fail(ErrMalformed)
}

func readString(value any, maxBytes int) (string, error) {
	text, ok := value.(string)
	if !ok {
		return "", fail(ErrMalformed)
	}
	if len(text) > maxBytes {
		return "", fail(ErrTooLarge)
	}
	return text, nil
}

func readPrintable(value any, maxBytes int) (string, error) {
	text, err := readString(value, maxBytes)
	if err != nil {
		return "", err
	}
	if !printablePattern.MatchString(text) {
		return "", fail(ErrMalformed)
	}
	return text, nil
}

func readKey(value any, pattern *regexp.Regexp) (string, error) {
	text, err := readString(value, limitKeyBytes)
	if err != nil {
		return "", err
	}
	if !pattern.MatchString(text) {
		return "", fail(ErrMalformed)
	}
	return text, nil
}

func readID(value any) (string, error) {
	return readKey(value, idPattern)
}

func readIssuerID(value any) (string, error) {
	return readKey(value, issuerIDPattern)
}

func readFeature(value any) (string, error) {
	return readKey(value, featurePattern)
}

func readShape(value any, pattern *regexp.Regexp) (string, error) {
	text, ok := value.(string)
	if !ok || !pattern.MatchString(text) {
		return "", fail(ErrMalformed)
	}
	return text, nil
}

func readThumbprint(value any) (string, error) {
	return readShape(value, thumbprintPattern)
}

func readNonce(value any) (string, error) {
	return readShape(value, noncePattern)
}

func readSlug(value any) (string, error) {
	return readShape(value, slugPattern)
}

func readInteger(value any) (int64, error) {
	if counter, ok := counterOf(value); ok {
		return counter, nil
	}
	return 0, fail(ErrMalformed)
}

func readMode(value any) (Mode, error) {
	if text, ok := value.(string); ok && isMode(text) {
		return Mode(text), nil
	}
	return "", fail(ErrMalformed)
}

func readBoolean(value any) (bool, error) {
	if flag, ok := value.(bool); ok {
		return flag, nil
	}
	return false, fail(ErrMalformed)
}

func readUniqueList(value any, maxEntries int, readEntry func(any) (string, error)) ([]string, error) {
	entries, ok := value.([]any)
	if !ok {
		return nil, fail(ErrMalformed)
	}
	if len(entries) > maxEntries {
		return nil, fail(ErrTooLarge)
	}
	list := make([]string, 0, len(entries))
	for _, entry := range entries {
		text, err := readEntry(entry)
		if err != nil {
			return nil, err
		}
		list = append(list, text)
	}
	seen := make(map[string]bool, len(list))
	for _, text := range list {
		if seen[text] {
			return nil, fail(ErrMalformed)
		}
		seen[text] = true
	}
	return list, nil
}

func readCeilingFeatures(value any) ([]string, error) {
	features, err := readUniqueList(value, limitFeatures, func(entry any) (string, error) {
		if entry == anyFeature {
			return anyFeature, nil
		}
		return readFeature(entry)
	})
	if err != nil {
		return nil, err
	}
	for _, feature := range features {
		if feature == anyFeature && len(features) != 1 {
			return nil, fail(ErrMalformed)
		}
	}
	return features, nil
}

type mapValueRule[T any] struct {
	read     func(any) (T, bool)
	maxBytes func(T) bool
}

func readKeyedMap[T any](value any, maxKeys int, rule mapValueRule[T]) (map[string]T, error) {
	object, err := readObject(value)
	if err != nil {
		return nil, err
	}
	if len(object.names) > maxKeys {
		return nil, fail(ErrTooLarge)
	}
	result := make(map[string]T, len(object.names))
	for _, name := range object.names {
		entry, ok := rule.read(object.members[name])
		if !ok || !featurePattern.MatchString(name) {
			return nil, fail(ErrMalformed)
		}
		result[name] = entry
	}
	for name, entry := range result {
		if len(name) > limitKeyBytes || rule.maxBytes != nil && !rule.maxBytes(entry) {
			return nil, fail(ErrTooLarge)
		}
	}
	return result, nil
}

var counterRule = mapValueRule[int64]{read: counterOf}

func readLimits(value any) (map[string]int64, error) {
	return readKeyedMap(value, limitLimits, counterRule)
}

func readDates(payload *jsonObject) (iat, nbf, exp int64, err error) {
	if iat, err = readInteger(payload.claim("iat")); err != nil {
		return 0, 0, 0, err
	}
	if nbf, err = readInteger(payload.claim("nbf")); err != nil {
		return 0, 0, 0, err
	}
	if exp, err = readInteger(payload.claim("exp")); err != nil {
		return 0, 0, 0, err
	}
	if iat > exp || nbf > exp {
		return 0, 0, 0, fail(ErrMalformed)
	}
	return iat, nbf, exp, nil
}

func isFutureIat(iat, now int64) bool {
	return iat > now+clockToleranceSeconds
}

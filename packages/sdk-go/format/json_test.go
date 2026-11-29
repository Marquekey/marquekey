package format

import (
	"errors"
	"strings"
	"testing"
)

func codeOf(err error) ErrorCode {
	var formatErr *Error
	if errors.As(err, &formatErr) {
		return formatErr.Code
	}
	return ""
}

func TestStrictJSONRejectsWhatTheSpecRejects(t *testing.T) {
	deep := strings.Repeat(`{"a":`, 64) + "1" + strings.Repeat("}", 64)
	cases := map[string]string{
		"bom":               "\xef\xbb\xbf{}",
		"invalid utf-8":     "{\"a\":\"\xff\"}",
		"encoded surrogate": "{\"a\":\"\xed\xa0\x80\"}",
		"duplicate":         `{"a":1,"a":2}`,
		"lone high":         `{"a":"\ud800"}`,
		"lone low":          `{"a":"\udc00"}`,
		"high then text":    `{"a":"\ud800x"}`,
		"raw control":       "{\"a\":\"\x01\"}",
		"bad escape":        `{"a":"\x"}`,
		"trailing comma":    `{"a":1,}`,
		"comment":           `{"a":1/**/}`,
		"nan":               `{"a":NaN}`,
		"after value":       `{} {}`,
		"depth 65":          deep[:0] + strings.Repeat("[", 64) + "{}" + strings.Repeat("]", 64),
		"vertical tab":      "{\"a\":\v1}",
		"leading zero":      `{"a":01}`,
		"plus":              `{"a":+1}`,
		"bare fraction":     `{"a":1.}`,
	}
	for name, text := range cases {
		if _, err := parseJSON([]byte(text)); codeOf(err) != ErrMalformed {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if _, err := parseJSON([]byte(deep)); err != nil {
		t.Errorf("depth 64 must be accepted: %v", err)
	}
}

func TestStrictJSONKeepsLexemesAndRawSpans(t *testing.T) {
	object, err := parseJSONObject([]byte(`{ "a" : 1.0 , "b":9007199254740991,"c":9007199254740992,"m": { "x" : "é😀" } ,"z":"\u0000"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := counterOf(object.claim("a")); ok {
		t.Error("1.0 is not a Counter")
	}
	if value, ok := counterOf(object.claim("b")); !ok || value != maxCounter {
		t.Error("2^53-1 is a Counter")
	}
	if _, ok := counterOf(object.claim("c")); ok {
		t.Error("2^53 is not a Counter")
	}
	meta := object.claim("m").(*jsonObject)
	if string(meta.raw) != `{ "x" : "é😀" }` {
		t.Errorf("raw span %q", meta.raw)
	}
	if meta.claim("x") != "é😀" || object.claim("z") != "\x00" {
		t.Error("escapes decode to UTF-8")
	}
	for _, lexeme := range []string{"-0", "1e3", "-1", "01", "1.5"} {
		if _, ok := counterOf(jsonNumber(lexeme)); ok {
			t.Errorf("%s is not a Counter", lexeme)
		}
	}
}

func TestBase64urlIsCanonical(t *testing.T) {
	for _, text := range []string{"QQ==", "QR", "A", "QQ\n", "Q+", "Q/"} {
		if _, err := decodeBase64url(text); codeOf(err) != ErrMalformed {
			t.Errorf("%q: %v", text, err)
		}
	}
	for text, want := range map[string]string{"": "", "QQ": "A", "QUI": "AB", "_-8": "\xff\xef"} {
		data, err := decodeBase64url(text)
		if err != nil || string(data) != want {
			t.Errorf("%q: %q %v", text, data, err)
		}
	}
}

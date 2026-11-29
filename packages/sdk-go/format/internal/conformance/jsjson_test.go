package conformance

import (
	"math"
	"strings"
	"testing"
)

func TestNumbersPrintLikeJavaScript(t *testing.T) {
	cases := map[float64]string{
		0:                        "0",
		math.Copysign(0, -1):     "0",
		1:                        "1",
		-1.5:                     "-1.5",
		0.1:                      "0.1",
		1e21:                     "1e+21",
		1e20:                     "100000000000000000000",
		123456789012345678901234: "1.2345678901234569e+23",
		5e-7:                     "5e-7",
		1e-6:                     "0.000001",
		1.5e300:                  "1.5e+300",
		0.30000000000000004:      "0.30000000000000004",
		9007199254740993:         "9007199254740992",
		math.Inf(1):              "null",
	}
	for value, want := range cases {
		if got := jsNumber(value); got != want {
			t.Errorf("jsNumber(%v) = %s, want %s", value, got, want)
		}
	}
}

func TestParseAndStringifyFollowJavaScript(t *testing.T) {
	cases := map[string]string{
		`{"b":1,"10":2,"a":3,"2":4,"01":5,"4294967295":6}`: `{"2":4,"10":2,"b":1,"a":3,"01":5,"4294967295":6}`,
		`{"a":1,"b":2,"a":3}`:                              `{"a":3,"b":2}`,
		`["\ud800","\udc00x","😀","\u0007","é"]`:            `["\ud800","\udc00x","😀","\u0007","é"]`,
		` [1.0, -0, 1e400, 2E-2] `:                         `[1,0,null,0.02]`,
		`"\/\b\f\n\r\t\"\\"`:                               `"/\b\f\n\r\t\"\\"`,
	}
	for input, want := range cases {
		value, err := parseJS([]byte(input))
		if err != nil {
			t.Fatalf("parse %s: %v", input, err)
		}
		if got := stringify(value); got != want {
			t.Errorf("%s -> %s, want %s", input, got, want)
		}
	}
}

func TestParseRejectsWhatJSONParseRejects(t *testing.T) {
	for _, input := range []string{"", "\ufeff{}", "{,}", "[1,]", "01", "1.", ".5", "+1", "NaN", `"a` + "\x01" + `"`, `"\x"`, `"\u12"`, "{} x", "tru"} {
		if _, err := parseJS([]byte(input)); err == nil {
			t.Errorf("accepted %q", input)
		}
	}
}

func TestInvalidUTF8DecodesLikeTextDecoder(t *testing.T) {
	got := stringify(decodeUTF8([]byte("a\xff\xe2\x82b\xf0\x9f\x98\x80\xed\xa0\x80\xc0\xaf")))
	want := `"a��b😀�����"`
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestCanonicalComparisonIgnoresMemberOrderOnly(t *testing.T) {
	a := mustParse(t, `{"x":{"b":1,"a":[1,2]},"y":2}`)
	b := mustParse(t, `{"y":2,"x":{"a":[1,2],"b":1}}`)
	c := mustParse(t, `{"y":2,"x":{"a":[2,1],"b":1}}`)
	if stringify(canonical(a)) != stringify(canonical(b)) {
		t.Fatal("member order must not matter")
	}
	if stringify(canonical(a)) == stringify(canonical(c)) {
		t.Fatal("array order must matter")
	}
}

func TestNestingBeyondTheDepthLimitIsASyntaxError(t *testing.T) {
	deep := strings.Repeat("[", jsMaxDepth) + strings.Repeat("]", jsMaxDepth)
	if _, err := parseJS([]byte(deep)); err != nil {
		t.Fatalf("depth %d: %v", jsMaxDepth, err)
	}
	if _, err := parseJS([]byte("[" + deep + "]")); err != errSyntax {
		t.Fatalf("depth %d: %v", jsMaxDepth+1, err)
	}
	if _, err := parseJS([]byte(strings.Repeat(`{"a":`, 1000000))); err != errSyntax {
		t.Fatalf("a deep object: %v", err)
	}
}

func TestAnOverlongLineIsEmittedAsAnInvalidLine(t *testing.T) {
	var lines []string
	long := strings.Repeat(" ", replyLineMaxBytes) + "{}"
	readLines(strings.NewReader(long+"\nnext\n"+long+"\u2028last"), func(line []byte) {
		lines = append(lines, string(line))
	})
	if len(lines) != 4 || lines[0] != string(overlongLine) || lines[1] != "next" || lines[2] != string(overlongLine) || lines[3] != "last" {
		t.Fatalf("lines %d %q", len(lines), lines[1:])
	}
	if _, err := parseJS(overlongLine); err == nil {
		t.Fatal("the overlong marker must not parse")
	}
}

func TestLinesSplitLikeReadline(t *testing.T) {
	var lines []string
	readLines(strings.NewReader("a\u2028b\u2029c\x85d\re\r\nf\n\ng"), func(line []byte) {
		lines = append(lines, string(line))
	})
	want := []string{"a", "b", "c\x85d", "e", "f", "", "g"}
	if len(lines) != len(want) {
		t.Fatalf("lines %q", lines)
	}
	for i := range want {
		if lines[i] != want[i] {
			t.Fatalf("lines %q", lines)
		}
	}
}

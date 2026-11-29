package conformance

import (
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type jsString []uint16

type jsUndefined struct{}

type jsObject struct {
	keys   []jsString
	values []any
}

var errSyntax = errors.New("conformance: invalid JSON")

var jsEscapes = map[uint16]uint16{'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}

func newJSString(text string) jsString {
	return utf16.Encode([]rune(text))
}

func (s jsString) equal(other jsString) bool {
	return slices.Equal(s, other)
}

func (s jsString) utf8() []byte {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		unit := rune(s[i])
		if utf16.IsSurrogate(unit) && unit < 0xdc00 && i+1 < len(s) && s[i+1] >= 0xdc00 && s[i+1] <= 0xdfff {
			out = utf8.AppendRune(out, utf16.DecodeRune(unit, rune(s[i+1])))
			i++
			continue
		}
		if utf16.IsSurrogate(unit) {
			unit = utf8.RuneError
		}
		out = utf8.AppendRune(out, unit)
	}
	return out
}

func (o *jsObject) get(key string) (any, bool) {
	wanted := newJSString(key)
	for i, candidate := range o.keys {
		if candidate.equal(wanted) {
			return o.values[i], true
		}
	}
	return nil, false
}

func (o *jsObject) set(key jsString, value any) {
	for i, candidate := range o.keys {
		if candidate.equal(key) {
			o.values[i] = value
			return
		}
	}
	o.keys = append(o.keys, key)
	o.values = append(o.values, value)
}

func arrayIndex(key jsString) (uint64, bool) {
	if len(key) == 0 || len(key) > 10 || key[0] == '0' && len(key) > 1 {
		return 0, false
	}
	var value uint64
	for _, unit := range key {
		if unit < '0' || unit > '9' {
			return 0, false
		}
		value = value*10 + uint64(unit-'0')
	}
	return value, value <= math.MaxUint32-1
}

func (o *jsObject) ordered() *jsObject {
	type member struct {
		key   jsString
		value any
		index uint64
		isIdx bool
	}
	members := make([]member, len(o.keys))
	for i, key := range o.keys {
		index, isIdx := arrayIndex(key)
		members[i] = member{key: key, value: o.values[i], index: index, isIdx: isIdx}
	}
	slices.SortStableFunc(members, func(a, b member) int {
		switch {
		case a.isIdx && b.isIdx:
			return compareUint(a.index, b.index)
		case a.isIdx:
			return -1
		case b.isIdx:
			return 1
		}
		return 0
	})
	result := &jsObject{}
	for _, m := range members {
		result.keys = append(result.keys, m.key)
		result.values = append(result.values, m.value)
	}
	return result
}

func compareUint(a, b uint64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func decodeUTF8(data []byte) jsString {
	out := make(jsString, 0, len(data))
	for i := 0; i < len(data); {
		r, size := decodeWHATWG(data[i:])
		out = utf16.AppendRune(out, r)
		i += size
	}
	return out
}

func decodeWHATWG(data []byte) (rune, int) {
	first := data[0]
	var need int
	var lower, upper byte = 0x80, 0xbf
	var code rune
	switch {
	case first < 0x80:
		return rune(first), 1
	case first >= 0xc2 && first <= 0xdf:
		need, code = 1, rune(first&0x1f)
	case first >= 0xe0 && first <= 0xef:
		need, code = 2, rune(first&0x0f)
		if first == 0xe0 {
			lower = 0xa0
		}
		if first == 0xed {
			upper = 0x9f
		}
	case first >= 0xf0 && first <= 0xf4:
		need, code = 3, rune(first&0x07)
		if first == 0xf0 {
			lower = 0x90
		}
		if first == 0xf4 {
			upper = 0x8f
		}
	default:
		return utf8.RuneError, 1
	}
	for seen := 1; seen <= need; seen++ {
		if seen >= len(data) || data[seen] < lower || data[seen] > upper {
			return utf8.RuneError, seen
		}
		lower, upper = 0x80, 0xbf
		code = code<<6 | rune(data[seen]&0x3f)
	}
	return code, need + 1
}

const jsMaxDepth = 512

type jsParser struct {
	text  jsString
	pos   int
	depth int
}

func parseJS(data []byte) (any, error) {
	p := &jsParser{text: decodeUTF8(data)}
	p.skipWhitespace()
	value, err := p.value()
	if err != nil {
		return nil, err
	}
	p.skipWhitespace()
	if p.pos != len(p.text) {
		return nil, errSyntax
	}
	return value, nil
}

func (p *jsParser) skipWhitespace() {
	for p.pos < len(p.text) {
		switch p.text[p.pos] {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

func (p *jsParser) peek() uint16 {
	if p.pos < len(p.text) {
		return p.text[p.pos]
	}
	return 0
}

func (p *jsParser) literal(word string) bool {
	if len(p.text)-p.pos < len(word) {
		return false
	}
	for i := 0; i < len(word); i++ {
		if p.text[p.pos+i] != uint16(word[i]) {
			return false
		}
	}
	p.pos += len(word)
	return true
}

func (p *jsParser) value() (any, error) {
	switch p.peek() {
	case '{', '[':
		return p.nested()
	case '"':
		return p.string()
	}
	switch {
	case p.literal("true"):
		return true, nil
	case p.literal("false"):
		return false, nil
	case p.literal("null"):
		return nil, nil
	}
	return p.number()
}

func (p *jsParser) nested() (any, error) {
	if p.depth >= jsMaxDepth {
		return nil, errSyntax
	}
	p.depth++
	defer func() { p.depth-- }()
	if p.peek() == '{' {
		return p.object()
	}
	return p.array()
}

func (p *jsParser) object() (any, error) {
	p.pos++
	object := &jsObject{}
	p.skipWhitespace()
	if p.peek() == '}' {
		p.pos++
		return object, nil
	}
	for {
		p.skipWhitespace()
		if p.peek() != '"' {
			return nil, errSyntax
		}
		key, err := p.string()
		if err != nil {
			return nil, err
		}
		p.skipWhitespace()
		if p.peek() != ':' {
			return nil, errSyntax
		}
		p.pos++
		p.skipWhitespace()
		value, err := p.value()
		if err != nil {
			return nil, err
		}
		object.set(key.(jsString), value)
		p.skipWhitespace()
		switch p.peek() {
		case ',':
			p.pos++
		case '}':
			p.pos++
			return object.ordered(), nil
		default:
			return nil, errSyntax
		}
	}
}

func (p *jsParser) array() (any, error) {
	p.pos++
	values := []any{}
	p.skipWhitespace()
	if p.peek() == ']' {
		p.pos++
		return values, nil
	}
	for {
		p.skipWhitespace()
		value, err := p.value()
		if err != nil {
			return nil, err
		}
		values = append(values, value)
		p.skipWhitespace()
		switch p.peek() {
		case ',':
			p.pos++
		case ']':
			p.pos++
			return values, nil
		default:
			return nil, errSyntax
		}
	}
}

func (p *jsParser) string() (any, error) {
	p.pos++
	out := jsString{}
	for {
		if p.pos >= len(p.text) {
			return nil, errSyntax
		}
		unit := p.text[p.pos]
		switch {
		case unit == '"':
			p.pos++
			return out, nil
		case unit < 0x20:
			return nil, errSyntax
		case unit != '\\':
			out = append(out, unit)
			p.pos++
			continue
		}
		if p.pos+1 >= len(p.text) {
			return nil, errSyntax
		}
		marker := p.text[p.pos+1]
		p.pos += 2
		if escaped, ok := jsEscapes[marker]; ok {
			out = append(out, escaped)
			continue
		}
		if marker != 'u' || p.pos+4 > len(p.text) {
			return nil, errSyntax
		}
		value, err := strconv.ParseUint(string(utf16.Decode(p.text[p.pos:p.pos+4])), 16, 16)
		if err != nil {
			return nil, errSyntax
		}
		out = append(out, uint16(value))
		p.pos += 4
	}
}

func (p *jsParser) digits() int {
	start := p.pos
	for p.pos < len(p.text) && p.text[p.pos] >= '0' && p.text[p.pos] <= '9' {
		p.pos++
	}
	return p.pos - start
}

func (p *jsParser) number() (any, error) {
	start := p.pos
	if p.peek() == '-' {
		p.pos++
	}
	switch {
	case p.peek() == '0':
		p.pos++
	case p.peek() >= '1' && p.peek() <= '9':
		p.digits()
	default:
		return nil, errSyntax
	}
	if p.peek() == '.' {
		p.pos++
		if p.digits() == 0 {
			return nil, errSyntax
		}
	}
	if p.peek() == 'e' || p.peek() == 'E' {
		p.pos++
		if p.peek() == '+' || p.peek() == '-' {
			p.pos++
		}
		if p.digits() == 0 {
			return nil, errSyntax
		}
	}
	value, err := strconv.ParseFloat(string(utf16.Decode(p.text[start:p.pos])), 64)
	if err != nil && !errors.Is(err, strconv.ErrRange) {
		return nil, errSyntax
	}
	return value, nil
}

func stringify(value any) string {
	var out strings.Builder
	writeJS(&out, value)
	return out.String()
}

func writeJS(out *strings.Builder, value any) {
	switch typed := value.(type) {
	case jsUndefined:
		out.WriteString("undefined")
	case nil:
		out.WriteString("null")
	case bool:
		out.WriteString(strconv.FormatBool(typed))
	case float64:
		out.WriteString(jsNumber(typed))
	case jsString:
		writeJSString(out, typed)
	case []any:
		out.WriteByte('[')
		for i, entry := range typed {
			if i > 0 {
				out.WriteByte(',')
			}
			writeJS(out, entry)
		}
		out.WriteByte(']')
	case *jsObject:
		out.WriteByte('{')
		for i, key := range typed.keys {
			if i > 0 {
				out.WriteByte(',')
			}
			writeJSString(out, key)
			out.WriteByte(':')
			writeJS(out, typed.values[i])
		}
		out.WriteByte('}')
	}
}

func writeJSString(out *strings.Builder, text jsString) {
	const hexDigits = "0123456789abcdef"
	escape := func(unit uint16) {
		out.WriteString(`\u`)
		for shift := 12; shift >= 0; shift -= 4 {
			out.WriteByte(hexDigits[unit>>shift&0xf])
		}
	}
	out.WriteByte('"')
	for i := 0; i < len(text); i++ {
		unit := text[i]
		switch {
		case unit == '"':
			out.WriteString(`\"`)
		case unit == '\\':
			out.WriteString(`\\`)
		case unit == '\b':
			out.WriteString(`\b`)
		case unit == '\f':
			out.WriteString(`\f`)
		case unit == '\n':
			out.WriteString(`\n`)
		case unit == '\r':
			out.WriteString(`\r`)
		case unit == '\t':
			out.WriteString(`\t`)
		case unit < 0x20:
			escape(unit)
		case unit >= 0xd800 && unit <= 0xdbff && i+1 < len(text) && text[i+1] >= 0xdc00 && text[i+1] <= 0xdfff:
			out.WriteRune(utf16.DecodeRune(rune(unit), rune(text[i+1])))
			i++
		case unit >= 0xd800 && unit <= 0xdfff:
			escape(unit)
		default:
			out.WriteRune(rune(unit))
		}
	}
	out.WriteByte('"')
}

func jsNumber(value float64) string {
	switch {
	case math.IsNaN(value) || math.IsInf(value, 0):
		return "null"
	case value == 0:
		return "0"
	case value < 0:
		return "-" + jsNumber(-value)
	}
	mantissa, exponent, _ := strings.Cut(strconv.FormatFloat(value, 'e', -1, 64), "e")
	digits := strings.Replace(mantissa, ".", "", 1)
	power, _ := strconv.Atoi(exponent)
	k, n := len(digits), power+1
	switch {
	case k <= n && n <= 21:
		return digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		return digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		return "0." + strings.Repeat("0", -n) + digits
	}
	sign := "+"
	if n-1 < 0 {
		sign = "-"
	}
	magnitude := strconv.Itoa(abs(n - 1))
	if k == 1 {
		return digits + "e" + sign + magnitude
	}
	return digits[:1] + "." + digits[1:] + "e" + sign + magnitude
}

func abs(value int) int {
	if value < 0 {
		return -value
	}
	return value
}

func canonical(value any) any {
	switch typed := value.(type) {
	case []any:
		out := make([]any, len(typed))
		for i, entry := range typed {
			out[i] = canonical(entry)
		}
		return out
	case *jsObject:
		order := make([]int, len(typed.keys))
		for i := range order {
			order[i] = i
		}
		slices.SortStableFunc(order, func(a, b int) int {
			return slices.Compare(typed.keys[a], typed.keys[b])
		})
		sorted := &jsObject{}
		for _, i := range order {
			sorted.keys = append(sorted.keys, typed.keys[i])
			sorted.values = append(sorted.values, canonical(typed.values[i]))
		}
		return sorted.ordered()
	}
	return value
}

func strictEqual(a, b any) bool {
	switch left := a.(type) {
	case jsString:
		right, ok := b.(jsString)
		return ok && left.equal(right)
	case float64:
		right, ok := b.(float64)
		return ok && left == right
	case bool:
		right, ok := b.(bool)
		return ok && left == right
	case nil:
		return b == nil
	}
	return false
}

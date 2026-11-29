package format

import (
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	jsonMaxDepth = 64
	maxCounter   = 1<<53 - 1
)

type jsonNumber string

var simpleEscapes = map[byte]rune{'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}

type jsonObject struct {
	names   []string
	members map[string]any
	raw     []byte
}

func (o *jsonObject) get(name string) (any, bool) {
	value, ok := o.members[name]
	return value, ok
}

func (o *jsonObject) has(name string) bool {
	_, ok := o.members[name]
	return ok
}

type jsonParser struct {
	text []byte
	pos  int
}

func parseJSON(data []byte) (any, error) {
	if len(data) >= 3 && data[0] == 0xef && data[1] == 0xbb && data[2] == 0xbf {
		return nil, fail(ErrMalformed)
	}
	if !utf8.Valid(data) {
		return nil, fail(ErrMalformed)
	}
	p := &jsonParser{text: data}
	value, ok := p.value(0)
	if !ok {
		return nil, fail(ErrMalformed)
	}
	p.skipWhitespace()
	if p.pos != len(p.text) {
		return nil, fail(ErrMalformed)
	}
	return value, nil
}

func parseJSONObject(data []byte) (*jsonObject, error) {
	value, err := parseJSON(data)
	if err != nil {
		return nil, err
	}
	object, ok := value.(*jsonObject)
	if !ok {
		return nil, fail(ErrMalformed)
	}
	return object, nil
}

func (p *jsonParser) skipWhitespace() {
	for p.pos < len(p.text) {
		switch p.text[p.pos] {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

func (p *jsonParser) peek() byte {
	if p.pos < len(p.text) {
		return p.text[p.pos]
	}
	return 0
}

func (p *jsonParser) literal(word string) bool {
	if len(p.text)-p.pos >= len(word) && string(p.text[p.pos:p.pos+len(word)]) == word {
		p.pos += len(word)
		return true
	}
	return false
}

func (p *jsonParser) value(depth int) (any, bool) {
	p.skipWhitespace()
	switch p.peek() {
	case '{':
		return p.object(depth + 1)
	case '[':
		return p.array(depth + 1)
	case '"':
		return p.string()
	}
	switch {
	case p.literal("true"):
		return true, true
	case p.literal("false"):
		return false, true
	case p.literal("null"):
		return nil, true
	}
	return p.number()
}

func (p *jsonParser) object(depth int) (any, bool) {
	if depth > jsonMaxDepth {
		return nil, false
	}
	start := p.pos
	p.pos++
	object := &jsonObject{members: map[string]any{}}
	p.skipWhitespace()
	if p.peek() == '}' {
		p.pos++
		object.raw = p.text[start:p.pos]
		return object, true
	}
	for {
		p.skipWhitespace()
		if p.peek() != '"' {
			return nil, false
		}
		name, ok := p.string()
		if !ok || object.has(name) {
			return nil, false
		}
		p.skipWhitespace()
		if p.peek() != ':' {
			return nil, false
		}
		p.pos++
		member, ok := p.value(depth)
		if !ok {
			return nil, false
		}
		object.names = append(object.names, name)
		object.members[name] = member
		p.skipWhitespace()
		next := p.peek()
		p.pos++
		if next == '}' {
			object.raw = p.text[start:p.pos]
			return object, true
		}
		if next != ',' {
			return nil, false
		}
	}
}

func (p *jsonParser) array(depth int) (any, bool) {
	if depth > jsonMaxDepth {
		return nil, false
	}
	p.pos++
	values := []any{}
	p.skipWhitespace()
	if p.peek() == ']' {
		p.pos++
		return values, true
	}
	for {
		value, ok := p.value(depth)
		if !ok {
			return nil, false
		}
		values = append(values, value)
		p.skipWhitespace()
		next := p.peek()
		p.pos++
		if next == ']' {
			return values, true
		}
		if next != ',' {
			return nil, false
		}
	}
}

func (p *jsonParser) string() (string, bool) {
	p.pos++
	var out []byte
	runStart := p.pos
	for {
		if p.pos >= len(p.text) {
			return "", false
		}
		c := p.text[p.pos]
		switch {
		case c == '"':
			out = append(out, p.text[runStart:p.pos]...)
			p.pos++
			return string(out), true
		case c < 0x20:
			return "", false
		case c != '\\':
			p.pos++
			continue
		}
		out = append(out, p.text[runStart:p.pos]...)
		decoded, ok := p.escape()
		if !ok {
			return "", false
		}
		out = utf8.AppendRune(out, decoded)
		runStart = p.pos
	}
}

func (p *jsonParser) escape() (rune, bool) {
	if p.pos+1 >= len(p.text) {
		return 0, false
	}
	marker := p.text[p.pos+1]
	if marker != 'u' {
		decoded, ok := simpleEscapes[marker]
		p.pos += 2
		return decoded, ok
	}
	unit, ok := p.hex4(p.pos + 2)
	if !ok {
		return 0, false
	}
	p.pos += 6
	if unit >= 0xdc00 && unit <= 0xdfff {
		return 0, false
	}
	if unit < 0xd800 || unit > 0xdbff {
		return rune(unit), true
	}
	if p.pos+1 >= len(p.text) || p.text[p.pos] != '\\' || p.text[p.pos+1] != 'u' {
		return 0, false
	}
	low, ok := p.hex4(p.pos + 2)
	if !ok || low < 0xdc00 || low > 0xdfff {
		return 0, false
	}
	p.pos += 6
	return utf16.DecodeRune(rune(unit), rune(low)), true
}

func (p *jsonParser) hex4(at int) (uint16, bool) {
	if at+4 > len(p.text) {
		return 0, false
	}
	value, err := strconv.ParseUint(string(p.text[at:at+4]), 16, 16)
	if err != nil {
		return 0, false
	}
	return uint16(value), true
}

func isDigit(c byte) bool {
	return c >= '0' && c <= '9'
}

func (p *jsonParser) digits(from int) int {
	for from < len(p.text) && isDigit(p.text[from]) {
		from++
	}
	return from
}

func (p *jsonParser) number() (any, bool) {
	end := p.pos
	if end < len(p.text) && p.text[end] == '-' {
		end++
	}
	switch {
	case end < len(p.text) && p.text[end] == '0':
		end++
	case end < len(p.text) && p.text[end] >= '1' && p.text[end] <= '9':
		end = p.digits(end + 1)
	default:
		return nil, false
	}
	if end+1 < len(p.text) && p.text[end] == '.' && isDigit(p.text[end+1]) {
		end = p.digits(end + 1)
	}
	if end < len(p.text) && (p.text[end] == 'e' || p.text[end] == 'E') {
		exponent := end + 1
		if exponent < len(p.text) && (p.text[exponent] == '+' || p.text[exponent] == '-') {
			exponent++
		}
		if exponent < len(p.text) && isDigit(p.text[exponent]) {
			end = p.digits(exponent)
		}
	}
	lexeme := jsonNumber(p.text[p.pos:end])
	p.pos = end
	return lexeme, true
}

func counterOf(value any) (int64, bool) {
	lexeme, ok := value.(jsonNumber)
	if !ok || len(lexeme) == 0 || len(lexeme) > 16 {
		return 0, false
	}
	if lexeme[0] == '0' && len(lexeme) > 1 {
		return 0, false
	}
	for i := 0; i < len(lexeme); i++ {
		if !isDigit(lexeme[i]) {
			return 0, false
		}
	}
	parsed, err := strconv.ParseInt(string(lexeme), 10, 64)
	if err != nil || parsed > maxCounter {
		return 0, false
	}
	return parsed, true
}

func isCounter(value int64) bool {
	return value >= 0 && value <= maxCounter
}

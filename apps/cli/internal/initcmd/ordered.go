package initcmd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

type ordered struct {
	keys   []string
	values map[string]json.RawMessage
}

func newOrdered() *ordered {
	return &ordered{values: map[string]json.RawMessage{}}
}

func (o *ordered) UnmarshalJSON(data []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	if delim, ok := token.(json.Delim); !ok || delim != '{' {
		return fmt.Errorf("expected an object")
	}
	o.keys, o.values = nil, map[string]json.RawMessage{}
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return err
		}
		key, _ := keyToken.(string)
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return err
		}
		if _, seen := o.values[key]; !seen {
			o.keys = append(o.keys, key)
		}
		o.values[key] = value
	}
	return nil
}

func encode(value any) []byte {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(value)
	return bytes.TrimRight(buffer.Bytes(), "\n")
}

func (o *ordered) MarshalJSON() ([]byte, error) {
	var buffer bytes.Buffer
	buffer.WriteByte('{')
	for index, key := range o.keys {
		if index > 0 {
			buffer.WriteByte(',')
		}
		buffer.Write(encode(key))
		buffer.WriteByte(':')
		buffer.Write(o.values[key])
	}
	buffer.WriteByte('}')
	return buffer.Bytes(), nil
}

func (o *ordered) has(key string) bool {
	_, ok := o.values[key]
	return ok
}

func (o *ordered) set(key string, value any) {
	if !o.has(key) {
		o.keys = append(o.keys, key)
	}
	switch typed := value.(type) {
	case *ordered:
		raw, _ := typed.MarshalJSON()
		o.values[key] = raw
	default:
		o.values[key] = encode(value)
	}
}

func (o *ordered) object(key string) *ordered {
	child := newOrdered()
	if raw, ok := o.values[key]; ok {
		if json.Unmarshal(raw, child) != nil {
			return newOrdered()
		}
	}
	return child
}

func (o *ordered) text(key string) string {
	var value string
	if raw, ok := o.values[key]; ok {
		_ = json.Unmarshal(raw, &value)
	}
	return value
}

func indentOf(source string) string {
	for _, line := range strings.Split(source, "\n") {
		trimmed := strings.TrimLeft(line, " \t")
		if trimmed != "" && trimmed != line && strings.HasPrefix(trimmed, "\"") {
			return line[:len(line)-len(trimmed)]
		}
	}
	return "  "
}

func (o *ordered) render(indent string, trailingNewline bool) string {
	raw, _ := o.MarshalJSON()
	var buffer bytes.Buffer
	if err := json.Indent(&buffer, raw, "", indent); err != nil {
		return string(raw)
	}
	if trailingNewline {
		buffer.WriteByte('\n')
	}
	return buffer.String()
}

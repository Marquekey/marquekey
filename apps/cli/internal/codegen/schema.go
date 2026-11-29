package codegen

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type node struct {
	Type       string            `json:"type"`
	Enum       []json.RawMessage `json:"enum"`
	Items      *node             `json:"items"`
	Required   []string          `json:"required"`
	Properties map[string]*node  `json:"properties"`
}

var identifier = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

func (n *node) keys() []string {
	keys := make([]string, 0, len(n.Properties))
	for key := range n.Properties {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func (n *node) isRequired(key string) bool {
	for _, name := range n.Required {
		if name == key {
			return true
		}
	}
	return false
}

func (n *node) ts() string {
	if n == nil {
		return "unknown"
	}
	if len(n.Enum) > 0 {
		literals := make([]string, len(n.Enum))
		for i, raw := range n.Enum {
			literals[i] = compact(raw)
		}
		return strings.Join(literals, " | ")
	}
	switch n.Type {
	case "string", "boolean", "null":
		return n.Type
	case "number", "integer":
		return "number"
	case "array":
		item := n.Items.ts()
		if strings.Contains(item, " | ") {
			item = "(" + item + ")"
		}
		return item + "[]"
	case "object":
		if len(n.Properties) == 0 {
			return "Record<string, unknown>"
		}
		fields := []string{}
		for _, key := range n.keys() {
			name := key
			if !identifier.MatchString(key) {
				name = quote(key)
			}
			optional := "?"
			if n.isRequired(key) {
				optional = ""
			}
			fields = append(fields, fmt.Sprintf("%s%s: %s", name, optional, n.Properties[key].ts()))
		}
		return "{ " + strings.Join(fields, "; ") + " }"
	}
	return "unknown"
}

func (n *node) goType() string {
	if n == nil {
		return "any"
	}
	if len(n.Enum) > 0 {
		for _, raw := range n.Enum {
			var text string
			if json.Unmarshal(raw, &text) != nil {
				return "any"
			}
		}
		return "string"
	}
	switch n.Type {
	case "string":
		return "string"
	case "boolean":
		return "bool"
	case "integer":
		return "int64"
	case "number":
		return "float64"
	case "array":
		return "[]" + n.Items.goType()
	case "object":
		if len(n.Properties) == 0 {
			return "map[string]any"
		}
		return n.goStruct()
	}
	return "any"
}

func (n *node) goStruct() string {
	if n.Type != "object" || len(n.Properties) == 0 {
		return "= " + n.goType()
	}
	var out strings.Builder
	out.WriteString("struct {\n")
	taken := map[string]bool{}
	for _, key := range n.keys() {
		name := pascal(key)
		for i := 2; taken[name]; i++ {
			name = pascal(key) + fmt.Sprint(i)
		}
		taken[name] = true
		tag := key
		if !n.isRequired(key) {
			tag += ",omitempty"
		}
		fmt.Fprintf(&out, "\t%s %s %s\n", name, n.Properties[key].goType(), structTag(tag))
	}
	out.WriteString("}")
	return out.String()
}

func structTag(tag string) string {
	quoted := "json:" + strconv.Quote(tag)
	if strings.ContainsRune(quoted, '`') {
		return strconv.Quote(quoted)
	}
	return "`" + quoted + "`"
}

package codegen

import (
	"bytes"
	"embed"
	"encoding/json"
	"go/format"
	"sort"
	"strconv"
	"strings"
	"text/template"
	"unicode"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

//go:embed templates/*.tmpl
var files embed.FS

const (
	LangTS = "ts"
	LangGo = "go"
)

type Item struct {
	Code     string `json:"code"`
	Archived bool   `json:"archived"`
}

type Catalog struct {
	V              int             `json:"v"`
	Product        string          `json:"product"`
	Features       []Item          `json:"features"`
	Limits         []Item          `json:"limits"`
	MetadataSchema json.RawMessage `json:"metadataSchema"`
	Msv            *int            `json:"msv"`
}

type entry struct {
	Quoted     string
	Name       string
	Deprecated bool
}

type view struct {
	Package       string
	ProductQuoted string
	Features      []entry
	Limits        []entry
	HasSchema     bool
	Msv           int
	SchemaJSON    string
	MetadataTS    string
	MetadataGo    string
}

func Parse(data []byte) (*Catalog, error) {
	catalog := &Catalog{}
	if err := json.Unmarshal(data, catalog); err != nil {
		return nil, output.Fail("local_error", "the catalog is not valid JSON: %v", err)
	}
	if catalog.V != 1 {
		return nil, output.Fail("local_error", "the catalog has version %d, which this CLI does not know; update the CLI", catalog.V)
	}
	return catalog, nil
}

func quote(value string) string {
	data, _ := json.Marshal(value)
	return string(data)
}

var initialisms = map[string]string{
	"ai": "AI", "api": "API", "http": "HTTP", "https": "HTTPS", "id": "ID", "ip": "IP", "scim": "SCIM",
	"sdk": "SDK", "siem": "SIEM", "sla": "SLA", "sso": "SSO", "ssh": "SSH", "tls": "TLS", "ui": "UI", "url": "URL",
}

func pascal(code string) string {
	words := strings.FieldsFunc(code, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	var name strings.Builder
	for _, word := range words {
		lower := strings.ToLower(word)
		if initialism, ok := initialisms[lower]; ok {
			name.WriteString(initialism)
			continue
		}
		name.WriteString(strings.ToUpper(lower[:1]) + word[1:])
	}
	if name.Len() == 0 || unicode.IsDigit(rune(name.String()[0])) {
		return "N" + name.String()
	}
	return name.String()
}

func entries(prefix string, items []Item) []entry {
	sorted := append([]Item(nil), items...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Code < sorted[j].Code })
	taken := map[string]bool{}
	list := make([]entry, 0, len(sorted))
	for _, item := range sorted {
		name := prefix + pascal(item.Code)
		for n := 2; taken[name]; n++ {
			name = prefix + pascal(item.Code) + strconv.Itoa(n)
		}
		taken[name] = true
		list = append(list, entry{Quoted: quote(item.Code), Name: name, Deprecated: item.Archived})
	}
	return list
}

func compact(raw json.RawMessage) string {
	var buffer bytes.Buffer
	if err := json.Compact(&buffer, raw); err != nil {
		return string(raw)
	}
	return buffer.String()
}

func schemaOf(raw json.RawMessage) (*node, error) {
	text := strings.TrimSpace(string(raw))
	if text == "" || text == "null" {
		return nil, nil
	}
	parsed := &node{}
	if err := json.Unmarshal(raw, parsed); err != nil {
		return nil, output.Fail("local_error", "the metadata schema is not valid: %v", err)
	}
	return parsed, nil
}

func (c *Catalog) view(pkg string) (*view, error) {
	schema, err := schemaOf(c.MetadataSchema)
	if err != nil {
		return nil, err
	}
	v := &view{
		Package:       pkg,
		ProductQuoted: quote(c.Product),
		Features:      entries("Feature", c.Features),
		Limits:        entries("Limit", c.Limits),
		MetadataTS:    "unknown",
		MetadataGo:    "= map[string]any",
	}
	if schema != nil {
		v.MetadataTS = schema.ts()
		v.MetadataGo = schema.goStruct()
		if c.Msv != nil {
			var generic any
			_ = json.Unmarshal(c.MetadataSchema, &generic)
			sorted, _ := json.Marshal(generic)
			v.HasSchema, v.Msv, v.SchemaJSON = true, *c.Msv, string(sorted)
		}
	}
	return v, nil
}

func render(name string, v *view) ([]byte, error) {
	tmpl, err := template.ParseFS(files, "templates/"+name)
	if err != nil {
		return nil, output.Internal(err)
	}
	var buffer bytes.Buffer
	if err := tmpl.Execute(&buffer, v); err != nil {
		return nil, output.Internal(err)
	}
	return buffer.Bytes(), nil
}

func Generate(c *Catalog, lang string, pkg string) ([]byte, error) {
	v, err := c.view(pkg)
	if err != nil {
		return nil, err
	}
	if lang == LangGo {
		source, err := render("go.tmpl", v)
		if err != nil {
			return nil, err
		}
		formatted, err := format.Source(source)
		if err != nil {
			return nil, output.Fail("local_error", "the generated Go does not parse: %v", err)
		}
		return formatted, nil
	}
	return render("typescript.tmpl", v)
}

func Diff(current string, next string) string {
	have, want := map[string]bool{}, map[string]bool{}
	currentLines, nextLines := strings.Split(current, "\n"), strings.Split(next, "\n")
	for _, line := range currentLines {
		have[line] = true
	}
	for _, line := range nextLines {
		want[line] = true
	}
	var out []string
	for _, line := range currentLines {
		if !want[line] {
			out = append(out, "- "+line)
		}
	}
	for _, line := range nextLines {
		if !have[line] {
			out = append(out, "+ "+line)
		}
	}
	return strings.Join(out, "\n")
}

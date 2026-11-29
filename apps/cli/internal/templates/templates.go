package templates

import (
	"embed"
	"path"
	"regexp"
)

//go:embed snippets
var files embed.FS

var placeholder = regexp.MustCompile(`\{\{(\w+)\}\}`)

func Snippet(language, kind string) (string, error) {
	data, err := files.ReadFile(path.Join("snippets", language, kind+".snippet"))
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func Render(text string, values map[string]string) string {
	return placeholder.ReplaceAllStringFunc(text, func(match string) string {
		if value, ok := values[match[2:len(match)-2]]; ok {
			return value
		}
		return match
	})
}

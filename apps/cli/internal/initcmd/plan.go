package initcmd

import (
	"os"
	"path/filepath"
	"strings"
)

type Settings struct {
	Product      string
	PublicKey    string
	Server       string
	DevPublicKey string
	DevMode      bool
	Codegen      bool
}

type Change struct {
	Path    string `json:"path"`
	Created bool   `json:"created"`
	Before  string `json:"-"`
	After   string `json:"-"`
	Diff    string `json:"diff"`
	Applied bool   `json:"applied"`
}

type Plan struct {
	Changes  []*Change
	Command  []string
	Warnings []string
	Notes    []string
}

func (p *Plan) add(dir string, path string, after string) {
	before, existed := readFile(filepath.Join(dir, path))
	if existed && before == after {
		return
	}
	p.Changes = append(p.Changes, &Change{Path: path, Created: !existed, Before: before, After: after, Diff: unifiedDiff(path, before, after, !existed)})
}

func (p *Plan) addNew(dir string, path string, content string) {
	if exists(filepath.Join(dir, path)) {
		return
	}
	p.add(dir, path, content)
}

func (p *Plan) isEmpty() bool {
	return len(p.Changes) == 0 && p.Command == nil
}

func isEnvFile(path string) bool {
	name := filepath.Base(path)
	return name == ".env" || strings.HasPrefix(name, ".env.") || strings.HasSuffix(name, ".env")
}

func writeChange(dir string, change *Change) error {
	target := filepath.Join(dir, change.Path)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	mode := os.FileMode(0o644)
	if info, err := os.Stat(target); err == nil {
		mode = info.Mode().Perm()
	}
	return os.WriteFile(target, []byte(change.After), mode)
}

var gitignoreLines = []string{".marquekey/*", "!.marquekey/context.json"}

func gitignoreAfter(current string) string {
	present := map[string]bool{}
	for _, line := range strings.Split(current, "\n") {
		present[strings.TrimSpace(line)] = true
	}
	missing := []string{}
	for _, line := range gitignoreLines {
		if !present[line] {
			missing = append(missing, line)
		}
	}
	if len(missing) == 0 {
		return current
	}
	prefix := current
	if prefix != "" && !strings.HasSuffix(prefix, "\n") {
		prefix += "\n"
	}
	return prefix + strings.Join(missing, "\n") + "\n"
}

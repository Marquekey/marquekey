package initcmd

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const (
	LangTS = "typescript"
	LangGo = "go"

	KindServer  = "server"
	KindCLI     = "cli"
	KindDesktop = "desktop"
	KindReact   = "react"

	TargetSource = "src"
	TargetDist   = "dist"
)

var (
	goPackage   = regexp.MustCompile(`(?m)^package\s+([A-Za-z0-9_]+)`)
	outDirField = regexp.MustCompile(`"outDir"\s*:\s*"([^"]*)"`)
	httpImport  = regexp.MustCompile(`"net/http"`)
)

type Candidate struct {
	Lang      string
	Kind      string
	Framework string
}

func (c Candidate) Label() string {
	label := c.Lang + " " + c.Kind
	if c.Framework != "" {
		label += " (" + c.Framework + ")"
	}
	return label
}

type Project struct {
	Dir        string
	Candidate  Candidate
	Manager    string
	Target     string
	OutDir     string
	Bundler    bool
	Package    *ordered
	PackageSrc string
	Entry      string
	GoDir      string
	GoPackage  string
	GoModule   string
}

func readFile(path string) (string, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	return string(data), true
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func loadPackage(dir string) (*ordered, string, error) {
	source, ok := readFile(filepath.Join(dir, "package.json"))
	if !ok {
		return nil, "", nil
	}
	pkg := newOrdered()
	if err := json.Unmarshal([]byte(source), pkg); err != nil {
		return nil, "", err
	}
	return pkg, source, nil
}

func dependencies(pkg *ordered) map[string]bool {
	names := map[string]bool{}
	if pkg == nil {
		return names
	}
	for _, group := range []string{"dependencies", "devDependencies", "peerDependencies"} {
		for _, key := range pkg.object(group).keys {
			names[key] = true
		}
	}
	return names
}

func tsCandidates(pkg *ordered) []Candidate {
	deps := dependencies(pkg)
	strong, server, weak := []Candidate{}, []Candidate{}, []Candidate{}
	if deps["electron"] {
		strong = append(strong, Candidate{LangTS, KindDesktop, "electron"})
	}
	if deps["next"] {
		strong = append(strong, Candidate{LangTS, KindServer, "next"})
	}
	if deps["hono"] {
		server = append(server, Candidate{LangTS, KindServer, "hono"})
	}
	if deps["express"] {
		server = append(server, Candidate{LangTS, KindServer, "express"})
	}
	if deps["react"] && deps["vite"] {
		weak = append(weak, Candidate{LangTS, KindReact, "vite"})
	}
	if pkg.has("bin") {
		weak = append(weak, Candidate{LangTS, KindCLI, ""})
	}
	for _, group := range [][]Candidate{strong, server, weak} {
		if len(group) > 0 {
			return group
		}
	}
	return nil
}

func goFiles(dir string) []string {
	entries, _ := os.ReadDir(dir)
	files := []string{}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() && strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, "_test.go") {
			files = append(files, filepath.Join(dir, name))
		}
	}
	return files
}

func goDirectory(root string) string {
	if len(goFiles(root)) > 0 {
		return root
	}
	entries, _ := os.ReadDir(filepath.Join(root, "cmd"))
	found := []string{}
	for _, entry := range entries {
		directory := filepath.Join(root, "cmd", entry.Name())
		if entry.IsDir() && exists(filepath.Join(directory, "main.go")) {
			found = append(found, directory)
		}
	}
	if len(found) == 1 {
		return found[0]
	}
	return root
}

func goCandidate(root string, goMod string) Candidate {
	if strings.Contains(goMod, "github.com/spf13/cobra") {
		return Candidate{LangGo, KindCLI, "cobra"}
	}
	for _, file := range goFiles(goDirectory(root)) {
		if source, ok := readFile(file); ok && httpImport.MatchString(source) {
			return Candidate{LangGo, KindServer, "net/http"}
		}
	}
	return Candidate{LangGo, KindCLI, ""}
}

func normalizeLang(value string) string {
	switch strings.ToLower(value) {
	case "ts", "typescript", "js", "javascript":
		return LangTS
	case "go", "golang":
		return LangGo
	}
	return ""
}

func candidates(dir string, pkg *ordered, goMod string, hasGoMod bool, lang string, kind string) []Candidate {
	found := []Candidate{}
	if pkg != nil && (lang == "" || lang == LangTS) {
		found = append(found, tsCandidates(pkg)...)
	}
	if hasGoMod && (lang == "" || lang == LangGo) {
		found = append(found, goCandidate(dir, goMod))
	}
	if kind != "" {
		filtered := []Candidate{}
		for _, candidate := range found {
			if candidate.Kind == kind {
				filtered = append(filtered, candidate)
			}
		}
		found = filtered
		if len(found) == 0 {
			switch {
			case lang == LangTS && pkg != nil, lang == "" && pkg != nil && !hasGoMod:
				found = []Candidate{{LangTS, kind, ""}}
			case lang == LangGo && hasGoMod, lang == "" && hasGoMod && pkg == nil:
				found = []Candidate{{LangGo, kind, ""}}
			}
		}
	}
	if len(found) == 0 && lang != "" {
		switch {
		case lang == LangTS && pkg != nil:
			found = []Candidate{{LangTS, KindServer, ""}}
		case lang == LangGo && hasGoMod:
			found = []Candidate{{LangGo, goCandidate(dir, goMod).Kind, ""}}
		}
	}
	sort.SliceStable(found, func(i, j int) bool { return found[i].Lang < found[j].Lang })
	return found
}

func detectManager(dir string, pkg *ordered) string {
	declared := ""
	if pkg != nil {
		declared = pkg.text("packageManager")
	}
	for _, name := range []string{"bun", "pnpm", "yarn", "npm"} {
		if strings.HasPrefix(declared, name+"@") {
			return name
		}
	}
	for _, lock := range []struct{ file, name string }{
		{"bun.lock", "bun"}, {"bun.lockb", "bun"}, {"pnpm-lock.yaml", "pnpm"}, {"yarn.lock", "yarn"}, {"package-lock.json", "npm"},
	} {
		if exists(filepath.Join(dir, lock.file)) {
			return lock.name
		}
	}
	return "npm"
}

func detectOutDir(dir string) string {
	if source, ok := readFile(filepath.Join(dir, "tsconfig.json")); ok {
		if match := outDirField.FindStringSubmatch(source); match != nil {
			return strings.Trim(strings.TrimPrefix(match[1], "./"), "/")
		}
	}
	return "dist"
}

func detectTarget(dir string, pkg *ordered, manager string, bundler bool, outDir string) string {
	if bundler || manager == "bun" {
		return TargetSource
	}
	deps := dependencies(pkg)
	if deps["@types/bun"] || deps["bun-types"] {
		return TargetSource
	}
	scripts := pkg.object("scripts")
	if !strings.Contains(scripts.text("build"), "tsc") {
		return TargetSource
	}
	prefix := outDir + "/"
	main := strings.TrimPrefix(pkg.text("main"), "./")
	if strings.HasPrefix(main, prefix) || strings.Contains(scripts.text("start"), prefix) || strings.Contains(scripts.text("dev"), prefix) {
		return TargetDist
	}
	return TargetSource
}

func detectEntry(dir string, pkg *ordered, target string, outDir string) string {
	main := strings.TrimPrefix(pkg.text("main"), "./")
	if main != "" && target == TargetSource && !strings.HasPrefix(main, outDir+"/") && exists(filepath.Join(dir, main)) {
		return main
	}
	if strings.HasPrefix(main, outDir+"/") {
		mapped := "src/" + strings.TrimSuffix(strings.TrimPrefix(main, outDir+"/"), ".js") + ".ts"
		if exists(filepath.Join(dir, mapped)) {
			return mapped
		}
	}
	for _, name := range []string{"src/index.ts", "src/server.ts", "src/app.ts", "src/main.ts", "index.ts", "server.ts"} {
		if exists(filepath.Join(dir, name)) {
			return name
		}
	}
	return ""
}

func (p *Project) fill(dir string, pkg *ordered, source string, goMod string) {
	p.Dir, p.Package, p.PackageSrc = dir, pkg, source
	if p.Candidate.Lang == LangGo {
		p.GoDir = goDirectory(dir)
		p.GoPackage = "main"
		for _, file := range goFiles(p.GoDir) {
			if content, ok := readFile(file); ok {
				if match := goPackage.FindStringSubmatch(content); match != nil {
					p.GoPackage = match[1]
					break
				}
			}
		}
		for _, line := range strings.Split(goMod, "\n") {
			if fields := strings.Fields(line); len(fields) == 2 && fields[0] == "module" {
				p.GoModule = fields[1]
			}
		}
		return
	}
	p.Manager = detectManager(dir, pkg)
	deps := dependencies(pkg)
	p.Bundler = deps["vite"] || deps["next"]
	p.OutDir = detectOutDir(dir)
	p.Target = detectTarget(dir, pkg, p.Manager, p.Bundler, p.OutDir)
	p.Entry = detectEntry(dir, pkg, p.Target, p.OutDir)
}

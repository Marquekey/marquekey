package initcmd

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/templates"
)

const (
	devCondition = "marquekey-dev-root"
	importName   = "#marquekey-dev"
	sdkPackage   = "@marquekey/sdk"
	goModulePath = "marquekey.com/go"
)

var (
	importLine   = regexp.MustCompile(`(?m)^import\s[^;]*?from\s+["'][^"']+["'];?[ \t]*$|^import\s+["'][^"']+["'];?[ \t]*$`)
	honoApp      = regexp.MustCompile(`(?m)^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*new\s+Hono\b[^\n]*\n`)
	expressApp   = regexp.MustCompile(`(?m)^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*express\(\)[^\n]*\n`)
	scriptRunner = regexp.MustCompile(`^(bun|node|tsx|ts-node|nodemon)\b`)
)

func (p *Project) destinations() (string, string) {
	if p.Target == TargetDist {
		return "./" + p.OutDir + "/license.dev.js", "./" + p.OutDir + "/license.nodev.js"
	}
	return "./src/license.dev.ts", "./src/license.nodev.ts"
}

func (p *Project) licenseSpecifier(from string) string {
	relative, err := filepath.Rel(filepath.Dir(from), "src/license")
	if err != nil {
		relative = "./license"
	}
	if !strings.HasPrefix(relative, ".") {
		relative = "./" + relative
	}
	if p.Target == TargetDist {
		return relative + ".js"
	}
	return relative
}

func quote(value string) string {
	return string(encode(value))
}

func tsLicense(p *Project, s Settings) string {
	var out strings.Builder
	out.WriteString("import { Marquekey } from \"" + sdkPackage + "\";\n")
	if p.Candidate.Kind == KindDesktop {
		out.WriteString("import { app } from \"electron\";\n")
	}
	out.WriteString("import { devPublicKey } from \"" + importName + "\";\n\n")
	out.WriteString("export const license = await Marquekey.load({\n")
	out.WriteString("  product: " + quote(s.Product) + ",\n")
	out.WriteString("  publicKey: " + quote(s.PublicKey) + ",\n")
	out.WriteString("  server: " + quote(s.Server) + ",\n")
	if p.Candidate.Kind == KindDesktop {
		out.WriteString("  storage: Marquekey.fileStorage(app.getPath(\"userData\")),\n")
	}
	out.WriteString("  devPublicKey,\n});\n")
	out.WriteString(exampleBlock(p.Candidate, s))
	return out.String()
}

func snippetKind(c Candidate) string {
	if c.Lang == LangTS && c.Kind == KindServer {
		return "server"
	}
	return c.Kind
}

func exampleBlock(c Candidate, s Settings) string {
	language := "typescript"
	if c.Lang == LangGo {
		language = "go"
	}
	snippet, err := templates.Snippet(language, snippetKind(c))
	if err != nil {
		return ""
	}
	publicKey := quote(s.PublicKey)
	if c.Lang == LangGo {
		publicKey = "[]string{" + publicKey + "}"
	}
	rendered := templates.Render(snippet, map[string]string{
		"product": quote(s.Product), "publicKey": publicKey, "server": quote(s.Server), "licenseKey": quote("<license key>"),
	})
	var out strings.Builder
	out.WriteString("\n// Example gate, the same snippet as \"Add to your app\" in the dashboard:\n")
	for _, line := range strings.Split(strings.TrimRight(rendered, "\n"), "\n") {
		if line == "" {
			out.WriteString("//\n")
		} else {
			out.WriteString("// " + line + "\n")
		}
	}
	return out.String()
}

func tsDev(s Settings) string {
	return "export const devPublicKey: string | undefined = " + quote(s.DevPublicKey) + ";\n"
}

func tsNoDev() string {
	return "export const devPublicKey: string | undefined = undefined;\n"
}

func withCondition(script string) (string, bool) {
	if strings.Contains(script, "--conditions="+devCondition) || strings.Contains(script, "--conditions "+devCondition) {
		return script, false
	}
	match := scriptRunner.FindString(script)
	if match == "" {
		return script, false
	}
	return match + " --conditions=" + devCondition + script[len(match):], true
}

func newDevScript(p *Project) string {
	if p.Entry == "" {
		return ""
	}
	if p.Target == TargetDist {
		main := p.Package.text("main")
		if main == "" {
			main = p.OutDir + "/" + strings.TrimSuffix(strings.TrimPrefix(p.Entry, "src/"), ".ts") + ".js"
		}
		return "node --conditions=" + devCondition + " " + strings.TrimPrefix(main, "./")
	}
	if p.Manager != "bun" && !dependencies(p.Package)["@types/bun"] {
		return ""
	}
	return "bun --conditions=" + devCondition + " --watch " + p.Entry
}

func editPackage(p *Project, s Settings, plan *Plan) string {
	pkg := p.Package
	indent := indentOf(p.PackageSrc)
	imports := pkg.object("imports")
	changed := false
	if !imports.has(importName) {
		dev, nodev := p.destinations()
		entry := newOrdered()
		entry.set(devCondition, dev)
		if p.Bundler {
			entry.set("development", dev)
		}
		entry.set("default", nodev)
		imports.set(importName, entry)
		pkg.set("imports", imports)
		changed = true
	}
	scripts := pkg.object("scripts")
	if !p.Bundler {
		if current := scripts.text("dev"); current != "" {
			if adjusted, ok := withCondition(current); ok {
				scripts.set("dev", adjusted)
				pkg.set("scripts", scripts)
				changed = true
			} else if !strings.Contains(current, devCondition) {
				plan.Warnings = append(plan.Warnings, fmt.Sprintf("the dev script %q does not start with bun, node or tsx; add --conditions=%s to it so the SDK accepts the development key", current, devCondition))
			}
		} else if script := newDevScript(p); script != "" {
			scripts.set("dev", script)
			pkg.set("scripts", scripts)
			changed = true
		} else {
			plan.Warnings = append(plan.Warnings, "there is no dev script and no entry file was found; run your app with --conditions="+devCondition+" so the SDK accepts the development key")
		}
	}
	if scripts.text("marquekey:codegen") == "" && s.Codegen {
		scripts.set("marquekey:codegen", "marquekey codegen --lang ts")
		pkg.set("scripts", scripts)
		changed = true
	}
	if !changed {
		return p.PackageSrc
	}
	return pkg.render(indent, strings.HasSuffix(p.PackageSrc, "\n") || p.PackageSrc == "")
}

func insertGate(source string, p *Project, entry string) string {
	framework := p.Candidate.Framework
	var app *regexp.Regexp
	var helper, call string
	switch framework {
	case "hono":
		app, helper, call = honoApp, "@marquekey/sdk/hono", `%s.use("/pro/*", requireFeature("sso", { license }));`
	case "express":
		app, helper, call = expressApp, "@marquekey/sdk/express", `%s.use("/pro", requireFeature("sso", { license }));`
	default:
		return source
	}
	if strings.Contains(source, helper) {
		return source
	}
	match := app.FindStringSubmatchIndex(source)
	if match == nil {
		return source
	}
	name := source[match[2]:match[3]]
	statement := fmt.Sprintf(call, name) + "\n"
	updated := source[:match[1]] + statement + source[match[1]:]
	imports := "import { requireFeature } from \"" + helper + "\";\nimport { license } from \"" + p.licenseSpecifier(entry) + "\";\n"
	all := importLine.FindAllStringIndex(updated, -1)
	if len(all) == 0 {
		return imports + "\n" + updated
	}
	end := all[len(all)-1][1]
	if end < len(updated) && updated[end] == '\n' {
		end++
	}
	return updated[:end] + imports + updated[end:]
}

func planTypeScript(p *Project, s Settings, plan *Plan) {
	if p.Package == nil {
		return
	}
	plan.add(p.Dir, "package.json", editPackage(p, s, plan))
	plan.addNew(p.Dir, "src/license.ts", tsLicense(p, s))
	plan.addNew(p.Dir, "src/license.dev.ts", tsDev(s))
	plan.addNew(p.Dir, "src/license.nodev.ts", tsNoDev())
	if p.Candidate.Kind == KindServer && p.Entry != "" && (p.Candidate.Framework == "hono" || p.Candidate.Framework == "express") {
		if source, ok := readFile(filepath.Join(p.Dir, p.Entry)); ok {
			if updated := insertGate(source, p, p.Entry); updated != source {
				plan.add(p.Dir, p.Entry, updated)
			}
		}
	}
	if !hasDependency(p, sdkPackage) {
		plan.Command = installCommand(p.Manager, sdkPackage)
	}
	if p.Bundler {
		plan.Notes = append(plan.Notes, "your bundler picks the development key only in dev mode; to let the SDK accept it there, add \""+devCondition+"\" to the dev resolve conditions (never to the production build)")
	}
}

func hasDependency(p *Project, name string) bool {
	return dependencies(p.Package)[name]
}

func installCommand(manager string, name string) []string {
	switch manager {
	case "bun", "pnpm", "yarn":
		return []string{manager, "add", name}
	}
	return []string{"npm", "install", name}
}

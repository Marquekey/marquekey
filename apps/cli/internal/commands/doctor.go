package commands

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/codegen"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

const (
	stepSkipped   = "skipped"
	maxScanBytes  = 1 << 20
	tsPackage     = "@marquekey/sdk"
	goModule      = "marquekey.com/go"
	generatedTS   = "marquekey.gen.ts"
	generatedGo   = "marquekey_gen.go"
	devImportName = "#marquekey-dev"
)

var (
	skippedDirs = map[string]bool{"node_modules": true, ".git": true, "dist": true, "build": true, ".next": true, "vendor": true, ".marquekey": true, "coverage": true}
	sourceExt   = map[string]bool{".ts": true, ".tsx": true, ".js": true, ".jsx": true, ".mjs": true, ".cjs": true, ".mts": true, ".cts": true, ".go": true}
	devFile     = regexp.MustCompile(`^license\.dev\.(ts|tsx|js|mjs|cjs|mts|cts)$|^license_dev\.go$`)
	testFile    = regexp.MustCompile(`\.(test|spec)\.[a-z]+$|_test\.go$`)
	devKeyText  = regexp.MustCompile(`mk_pub_dev_[A-Za-z0-9_-]+`)
	publicKey   = regexp.MustCompile(`mk_pub_(test|live)_[A-Za-z0-9_-]+`)
	devImport   = regexp.MustCompile(`(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'][^"']*license\.dev(?:\.[a-z]+)?["']`)
	envAccess   = regexp.MustCompile(`process\.env|Bun\.env|import\.meta\.env|Deno\.env|os\.Getenv|os\.LookupEnv|std::env`)
	devKeyName  = regexp.MustCompile(`(?i)dev_?public_?key|dev_?root_?(public_?)?key`)
	envLine     = regexp.MustCompile(`(?i)^\s*(export\s+)?[A-Z0-9_]*DEV_?(PUBLIC|ROOT)_?KEY[A-Z0-9_]*\s*=`)
	goPackage   = regexp.MustCompile(`(?m)^package\s+([A-Za-z0-9_]+)`)
)

type finding struct {
	File string `json:"file"`
	Line int    `json:"line,omitempty"`
	Text string `json:"text"`
}

type scan struct {
	root      string
	devFiles  []string
	findings  []finding
	keys      map[string][]string
	generated []string
}

func (s *scan) add(file string, line int, text string) {
	s.findings = append(s.findings, finding{File: file, Line: line, Text: text})
}

func scanProject(root string) (*scan, error) {
	result := &scan{root: root, keys: map[string][]string{}}
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		name := entry.Name()
		if entry.IsDir() {
			if skippedDirs[name] && path != root {
				return filepath.SkipDir
			}
			return nil
		}
		relative, _ := filepath.Rel(root, path)
		isEnv := name == ".env" || strings.HasPrefix(name, ".env.")
		if !isEnv && !sourceExt[filepath.Ext(name)] {
			return nil
		}
		if name == generatedTS || name == generatedGo {
			result.generated = append(result.generated, relative)
			return nil
		}
		info, err := entry.Info()
		if err != nil || info.Size() > maxScanBytes {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		switch {
		case isEnv:
			result.scanEnvFile(relative, string(data))
		default:
			result.scanSource(relative, name, string(data))
		}
		return nil
	})
	return result, err
}

func (s *scan) scanEnvFile(file string, text string) {
	reader := bufio.NewScanner(strings.NewReader(text))
	for line := 1; reader.Scan(); line++ {
		if envLine.MatchString(reader.Text()) || devKeyText.MatchString(reader.Text()) {
			s.add(file, line, "the development public key is in an environment file; it must be a constant in license.dev.* (license_dev.go in Go)")
		}
	}
}

func (s *scan) scanSource(file string, name string, text string) {
	isDev := devFile.MatchString(name)
	isTest := testFile.MatchString(name)
	if isDev {
		s.devFiles = append(s.devFiles, file)
		if name == "license_dev.go" && !strings.Contains(text, "//go:build marquekeydev") {
			s.add(file, 1, "license_dev.go needs the //go:build marquekeydev line so release builds never include the development key")
		}
	}
	reader := bufio.NewScanner(strings.NewReader(text))
	reader.Buffer(make([]byte, 0, 64*1024), maxScanBytes)
	for line := 1; reader.Scan(); line++ {
		content := reader.Text()
		if !isTest {
			for _, key := range publicKey.FindAllString(content, -1) {
				s.keys[key] = append(s.keys[key], file)
			}
		}
		if devKeyName.MatchString(content) && envAccess.MatchString(content) {
			s.add(file, line, "devPublicKey is read from an environment variable; the customer controls the environment of a self-hosted product")
			continue
		}
		if !isDev && !isTest && devKeyText.MatchString(content) {
			s.add(file, line, "the development public key is written outside license.dev.*")
			continue
		}
		if !isDev && devImport.MatchString(content) {
			s.add(file, line, "license.dev is imported directly, so production builds bundle it; import "+devImportName+" instead")
		}
	}
}

type packageJSON struct {
	Dependencies     map[string]string `json:"dependencies"`
	DevDependencies  map[string]string `json:"devDependencies"`
	PeerDependencies map[string]string `json:"peerDependencies"`
	Imports          map[string]any    `json:"imports"`
}

type project struct {
	root  string
	pkg   *packageJSON
	hasGo bool
	goMod string
}

func findProject(start string, limit string) (*project, error) {
	for dir := start; ; dir = filepath.Dir(dir) {
		found := &project{root: dir}
		if data, err := os.ReadFile(filepath.Join(dir, "package.json")); err == nil {
			found.pkg = &packageJSON{}
			if err := json.Unmarshal(data, found.pkg); err != nil {
				return nil, output.Fail("local_error", "%s is not valid JSON: %v", filepath.Join(dir, "package.json"), err)
			}
		}
		if data, err := os.ReadFile(filepath.Join(dir, "go.mod")); err == nil {
			found.hasGo, found.goMod = true, string(data)
		}
		if found.pkg != nil || found.hasGo {
			return found, nil
		}
		if dir == limit || filepath.Dir(dir) == dir {
			return nil, (&output.Error{Code: "project_not_detected", Message: "there is no package.json or go.mod in " + start + " or above it"}).
				WithNext(output.Next{Command: "cd <your project>", Reason: "run this from the folder of your app"})
		}
	}
}

func (p *project) sdk() (string, string, bool) {
	if p.pkg != nil {
		for _, group := range []map[string]string{p.pkg.Dependencies, p.pkg.DevDependencies, p.pkg.PeerDependencies} {
			if declared, ok := group[tsPackage]; ok {
				return "typescript", declared, true
			}
		}
	}
	if p.hasGo {
		for _, line := range strings.Split(p.goMod, "\n") {
			fields := strings.Fields(strings.TrimPrefix(strings.TrimSpace(line), "require"))
			if len(fields) >= 2 && fields[0] == goModule {
				return "go", fields[1], true
			}
		}
	}
	return "", "", false
}

func (p *project) installedVersion() string {
	data, err := os.ReadFile(filepath.Join(p.root, "node_modules", "@marquekey", "sdk", "package.json"))
	if err != nil {
		return ""
	}
	installed := struct {
		Version string `json:"version"`
	}{}
	_ = json.Unmarshal(data, &installed)
	return installed.Version
}

type doctor struct {
	app     *app.App
	project *project
	scan    *scan
	session *session
	steps   []output.CheckStep
}

func (d *doctor) record(name string, started time.Time, result string, code string, detail string, next ...output.Next) {
	step := output.CheckStep{Name: name, Result: result, Detail: detail, DurationMs: time.Since(started).Milliseconds(), Code: code, Next: next}
	d.steps = append(d.steps, step)
	auth.PrintStep(d.app, step)
}

func (d *doctor) checkSDK() {
	started := time.Now()
	language, declared, found := d.project.sdk()
	if !found {
		d.record("SDK", started, auth.StepFailed, "local_error", "neither "+tsPackage+" nor "+goModule+" is declared in this project",
			output.Next{Command: d.app.Name + " init", Reason: "add the SDK and its configuration"})
		return
	}
	detail := fmt.Sprintf("%s %s (%s)", map[string]string{"typescript": tsPackage, "go": goModule}[language], declared, language)
	if language == "typescript" {
		installed := d.project.installedVersion()
		if installed == "" {
			d.record("SDK", started, auth.StepWarning, "local_error", detail+", not installed in node_modules", output.Next{Command: "install the dependencies of the project", Reason: "node_modules has no " + tsPackage})
			return
		}
		detail += ", installed " + installed
	}
	d.record("SDK", started, auth.StepOK, "", detail)
}

func (d *doctor) checkConfiguration(folder *contexts.Folder) {
	started := time.Now()
	if folder.Saved == nil {
		d.record("Config", started, auth.StepWarning, "local_error", "there is no "+filepath.Join(contexts.DirName, contexts.FileName)+"; commands need --product and --mode",
			output.Next{Command: d.app.Name + " init", Reason: "save the product and mode of this project"})
		return
	}
	detail := "product " + cell(folder.Saved.Product) + ", mode " + cell(folder.Saved.Mode) + " (" + folder.Path + ")"
	d.record("Config", started, auth.StepOK, "", detail)
}

func (d *doctor) checkDevKey() {
	started := time.Now()
	findings := append([]finding{}, d.scan.findings...)
	if len(d.scan.devFiles) > 0 && (d.project.pkg == nil || d.project.pkg.Imports[devImportName] == nil) && !d.project.hasGo {
		findings = append(findings, finding{File: "package.json", Text: "license.dev.* exists but package.json has no " + devImportName + " in imports, so nothing keeps it out of production"})
	}
	if len(findings) == 0 {
		d.record("Dev key", started, auth.StepOK, "", "no devPublicKey outside license.dev.*, none read from the environment")
		return
	}
	described := []string{}
	for _, item := range findings {
		described = append(described, describeFinding(item))
	}
	detail := strings.Join(described, "; ")
	d.record("Dev key", started, auth.StepFailed, "dev_root_in_use", detail,
		output.Next{Command: d.app.Name + " init", Reason: "wire the development key through " + devImportName + " (license.dev.* and license.nodev.*)"})
}

func describeFinding(f finding) string {
	where := f.File
	if f.Line > 0 {
		where = fmt.Sprintf("%s:%d", f.File, f.Line)
	}
	return where + ": " + f.Text
}

func (d *doctor) skip(name string, reason string, next ...output.Next) {
	d.record(name, time.Now(), stepSkipped, "", reason, next...)
}

func (d *doctor) productNext() output.Next {
	return output.Next{Command: d.app.Name + " doctor --product <slug>", Reason: "choose the product"}
}

func (d *doctor) signIn() output.Next {
	return output.Next{Command: d.app.Name + " auth login", Reason: "sign in to check this against the server"}
}

func (d *doctor) checkModeKey(ctx context.Context, product map[string]any) {
	started := time.Now()
	if len(d.scan.keys) == 0 {
		d.record("Mode key", started, auth.StepWarning, "invalid_config", "no mk_pub_test_ or mk_pub_live_ key found in the project; Marquekey.load needs the public key of the mode",
			output.Next{Command: d.app.Name + " products catalog export", Reason: "see the product, then copy its public key from the dashboard"})
		return
	}
	if product == nil {
		d.skip("Mode key", fmt.Sprintf("%d public key(s) found; pass --product to compare them with its roots", len(d.scan.keys)), d.productNext())
		return
	}
	productID, _ := product["id"].(string)
	roots := map[string]string{}
	keys, err := d.session.object(ctx, http.MethodGet, "/v1/products/"+url.PathEscape(productID)+"/public-keys", nil, nil)
	if err != nil {
		typed := output.Internal(err)
		d.record("Mode key", started, auth.StepFailed, typed.Code, typed.Message, typed.Next...)
		return
	}
	for _, mode := range []string{contexts.ModeTest, contexts.ModeLive} {
		if key, _ := sub(keys, mode)["publicKey"].(string); key != "" {
			roots[key] = mode
		}
	}
	details := []string{}
	failed := false
	for key, files := range d.scan.keys {
		mode, known := roots[key]
		if !known {
			failed = true
			details = append(details, fmt.Sprintf("%s in %s is not a root of %s", shorten(key), files[0], cell(product["slug"])))
			continue
		}
		details = append(details, fmt.Sprintf("%s in %s is the %s root", shorten(key), files[0], mode))
	}
	if failed {
		d.record("Mode key", started, auth.StepFailed, "mode_mismatch", strings.Join(details, "; "),
			output.Next{Command: d.app.Name + " api roots get " + productID + " test", Reason: "see the public key of the mode"})
		return
	}
	d.record("Mode key", started, auth.StepOK, "", strings.Join(details, "; "))
}

func shorten(key string) string {
	if len(key) > 20 {
		return key[:20] + "..."
	}
	return key
}

func (d *doctor) checkCodegen(ctx context.Context, product map[string]any) {
	started := time.Now()
	if len(d.scan.generated) == 0 {
		d.record("Codegen", started, stepSkipped, "", "no generated file ("+generatedTS+" or "+generatedGo+"); optional", output.Next{Command: d.app.Name + " codegen", Reason: "generate typed features and limits"})
		return
	}
	if product == nil {
		d.skip("Codegen", fmt.Sprintf("%d generated file(s) found; pass --product to compare them with the catalog", len(d.scan.generated)), d.productNext())
		return
	}
	productID, _ := product["id"].(string)
	catalog := &codegen.Catalog{}
	if err := d.session.conn.Client.JSON(ctx, http.MethodGet, "/v1/products/"+url.PathEscape(productID)+"/catalog", nil, catalog); err != nil {
		typed := output.Internal(err)
		d.record("Codegen", started, auth.StepFailed, typed.Code, typed.Message, typed.Next...)
		return
	}
	stale := []string{}
	for _, relative := range d.scan.generated {
		current, err := os.ReadFile(filepath.Join(d.scan.root, relative))
		if err != nil {
			continue
		}
		lang, pkg := codegen.LangTS, "main"
		if strings.HasSuffix(relative, ".go") {
			lang = codegen.LangGo
			if match := goPackage.FindSubmatch(current); match != nil {
				pkg = string(match[1])
			}
		}
		expected, err := codegen.Generate(catalog, lang, pkg)
		if err != nil {
			continue
		}
		if string(expected) != string(current) {
			stale = append(stale, relative+" ("+d.app.Name+" codegen --lang "+lang+" --out "+relative+")")
		}
	}
	if len(stale) > 0 {
		d.record("Codegen", started, auth.StepFailed, "catalog_drift", "out of date with the catalog: "+strings.Join(stale, ", "),
			output.Next{Command: d.app.Name + " codegen", Reason: "regenerate the file"})
		return
	}
	d.record("Codegen", started, auth.StepOK, "", fmt.Sprintf("%d generated file(s) match the catalog", len(d.scan.generated)))
}

func (d *doctor) checkSrc(ctx context.Context, product map[string]any) {
	started := time.Now()
	if product == nil {
		d.skip("Src", "pass --product to reach the server your app activates against", d.productNext())
		return
	}
	src, _ := product["srcUrl"].(string)
	if src == "" {
		d.record("Src", started, stepSkipped, "", "the product has no src URL yet; documents will name the server once it is set")
		return
	}
	client, err := api.NewClient(src, "", brand.UserAgent(d.app.Version))
	if err == nil {
		var health any
		err = client.Call(ctx, api.Request{Method: http.MethodGet, Path: "/healthz"}, &health)
	}
	if err != nil {
		typed := output.Internal(err)
		d.record("Src", started, auth.StepFailed, typed.Code, src+": "+typed.Message, typed.Next...)
		return
	}
	d.record("Src", started, auth.StepOK, "", src+" answers")
}

func doctorCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "doctor",
		Short: "Check the project: SDK, configuration, the development key, the public key of the mode, codegen and the server",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runDoctor(cmd.Context(), a)
		},
	}
}

func runDoctor(ctx context.Context, a *app.App) error {
	folder, err := contexts.Open(a)
	if err != nil {
		return err
	}
	start := a.Dir
	if start == "" {
		if start, err = os.Getwd(); err != nil {
			return output.Internal(err)
		}
	}
	found, err := findProject(start, folder.Root)
	if err != nil {
		return err
	}
	scanned, err := scanProject(found.root)
	if err != nil {
		return output.Internal(err)
	}
	d := &doctor{app: a, project: found, scan: scanned}
	d.checkSDK()
	d.checkConfiguration(folder)
	d.checkDevKey()
	var product map[string]any
	opened, connectErr := open(ctx, a)
	if connectErr == nil {
		d.session = opened
		if ref := opened.productContext(); ref != "" {
			if looked, err := opened.productByRef(ctx, ref); err == nil {
				product = looked
			}
		}
	}
	if d.session == nil {
		reason := "not signed in"
		if connectErr != nil {
			reason = output.Internal(connectErr).Message
		}
		d.skip("Mode key", reason, d.signIn())
		d.skip("Codegen", reason, d.signIn())
		d.skip("Src", reason, d.signIn())
	} else {
		d.checkModeKey(ctx, product)
		d.checkCodegen(ctx, product)
		d.checkSrc(ctx, product)
	}
	for index := range d.steps {
		if d.steps[index].Next == nil {
			d.steps[index].Next = []output.Next{}
		}
	}
	for _, step := range d.steps {
		if step.Result != auth.StepFailed {
			continue
		}
		failure := &output.Error{Code: step.Code, Message: step.Name + ": " + step.Detail, Next: step.Next}
		for _, each := range d.steps {
			failure.Issues = append(failure.Issues, each)
		}
		return failure
	}
	a.Out.Result(map[string]any{"project": found.root, "steps": d.steps})
	return nil
}

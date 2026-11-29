package initcmd

import (
	"path/filepath"
	"strings"
)

func goLicense(p *Project, s Settings) string {
	var out strings.Builder
	out.WriteString("package " + p.GoPackage + "\n\n")
	out.WriteString("import (\n\t\"context\"\n\n\tmarquekey \"" + goModulePath + "\"\n)\n\n")
	out.WriteString("const (\n")
	out.WriteString("\tmarquekeyProduct   = " + quote(s.Product) + "\n")
	out.WriteString("\tmarquekeyPublicKey = " + quote(s.PublicKey) + "\n")
	out.WriteString("\tmarquekeyServer    = " + quote(s.Server) + "\n")
	out.WriteString(")\n\n")
	out.WriteString("func loadLicense(ctx context.Context) (*marquekey.License, error) {\n")
	out.WriteString("\treturn marquekey.Load(ctx, marquekey.Config{\n")
	out.WriteString("\t\tProduct:      marquekeyProduct,\n")
	out.WriteString("\t\tPublicKeys:   []string{marquekeyPublicKey},\n")
	out.WriteString("\t\tDevPublicKey: devPublicKey,\n")
	out.WriteString("\t\tServer:       marquekeyServer,\n")
	out.WriteString("\t\tAutoRefresh:  true,\n")
	out.WriteString("\t})\n}\n")
	out.WriteString(exampleBlock(p.Candidate, s))
	return out.String()
}

func goDev(p *Project, s Settings) string {
	return "//go:build marquekeydev\n\npackage " + p.GoPackage + "\n\nconst devPublicKey = " + quote(s.DevPublicKey) + "\n"
}

func goNoDev(p *Project) string {
	return "//go:build !marquekeydev\n\npackage " + p.GoPackage + "\n\nconst devPublicKey = \"\"\n"
}

func planGo(p *Project, s Settings, plan *Plan) {
	relative, err := filepath.Rel(p.Dir, p.GoDir)
	if err != nil {
		relative = "."
	}
	file := func(name string) string { return filepath.ToSlash(filepath.Join(relative, name)) }
	plan.addNew(p.Dir, file("license.go"), goLicense(p, s))
	plan.addNew(p.Dir, file("license_dev.go"), goDev(p, s))
	plan.addNew(p.Dir, file("license_nodev.go"), goNoDev(p))
	if !strings.Contains(readOr(filepath.Join(p.Dir, "go.mod")), goModulePath) {
		plan.Command = []string{"go", "get", goModulePath}
	}
	plan.Notes = append(plan.Notes, "run your app with -tags marquekeydev to load the development key; release builds never include it")
	if s.Codegen {
		plan.addNew(p.Dir, file("generate.go"), "package "+p.GoPackage+"\n\n//go:generate marquekey codegen --lang go --package "+p.GoPackage+"\n")
	}
}

func readOr(path string) string {
	content, _ := readFile(path)
	return content
}

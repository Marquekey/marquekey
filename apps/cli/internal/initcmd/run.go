package initcmd

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

func buildPlan(project *Project, settings Settings) *Plan {
	plan := &Plan{Changes: []*Change{}}
	if project.Candidate.Lang == LangGo {
		planGo(project, settings, plan)
	} else {
		planTypeScript(project, settings, plan)
	}
	plan.add(project.Dir, ".gitignore", gitignoreAfter(readOr(filepath.Join(project.Dir, ".gitignore"))))
	if settings.DevMode {
		return plan
	}
	path := filepath.Join(contexts.DirName, contexts.FileName)
	saved := contexts.Saved{}
	_ = json.Unmarshal([]byte(readOr(filepath.Join(project.Dir, path))), &saved)
	saved.Version, saved.Product = 1, settings.Product
	if !contexts.ValidMode(saved.Mode) {
		saved.Mode = contexts.ModeTest
	}
	encoded, _ := json.MarshalIndent(saved, "", "  ")
	plan.add(project.Dir, path, string(encoded)+"\n")
	return plan
}

func uncommitted(dir string, changes []*Change) []string {
	paths := []string{}
	for _, change := range changes {
		if !change.Created {
			paths = append(paths, change.Path)
		}
	}
	if len(paths) == 0 {
		return nil
	}
	data, err := exec.Command("git", append([]string{"-C", dir, "status", "--porcelain", "--"}, paths...)...).Output()
	if err != nil {
		return nil
	}
	dirty := []string{}
	for _, line := range strings.Split(string(data), "\n") {
		if len(line) > 3 {
			dirty = append(dirty, strings.TrimSpace(line[3:]))
		}
	}
	return dirty
}

func selectChanges(a *app.App, opts options, plan *Plan) ([]*Change, bool, error) {
	if opts.yes {
		return plan.Changes, plan.Command != nil, nil
	}
	if !a.CanPrompt() {
		return nil, false, app.ConfirmationRequired("apply these changes", output.Next{Command: a.Name + " init --yes", Reason: "apply every change without asking"})
	}
	answer, err := a.Ask("Apply [a]ll, choose [f]ile by file, or [c]ancel? [a/f/c]")
	if err != nil {
		return nil, false, err
	}
	switch strings.ToLower(answer) {
	case "", "a", "all", "y", "yes":
		return plan.Changes, plan.Command != nil, nil
	case "f", "file":
		chosen := []*Change{}
		for _, change := range plan.Changes {
			yes, err := a.Confirm("Apply "+change.Path+"?", true)
			if err != nil {
				return nil, false, err
			}
			if yes {
				chosen = append(chosen, change)
			}
		}
		install := false
		if plan.Command != nil {
			if install, err = a.Confirm("Run "+strings.Join(plan.Command, " ")+"?", true); err != nil {
				return nil, false, err
			}
		}
		return chosen, install, nil
	}
	return nil, false, &output.Error{Code: "canceled", Message: "canceled; nothing was changed"}
}

func run(ctx context.Context, a *app.App, opts options) error {
	dir, err := workingDir(a)
	if err != nil {
		return err
	}
	project, err := detect(a, dir, opts)
	if err != nil {
		return err
	}
	settings, source, err := settingsFor(ctx, a, opts)
	if err != nil {
		return err
	}
	if !opts.codegen && !opts.yes && a.CanPrompt() {
		if settings.Codegen, err = a.Confirm("Add a codegen script for typed features and limits?", false); err != nil {
			return err
		}
	}
	plan := buildPlan(project, settings)
	result := &Result{Lang: project.Candidate.Lang, Kind: project.Candidate.Kind, Product: settings.Product, Source: source, DryRun: opts.dryRun, Changes: plan.Changes, Next: []string{}}
	for _, warning := range plan.Warnings {
		a.Out.Warn("init_manual_step", warning)
	}
	if plan.isEmpty() {
		a.Out.Human("Nothing to change: this project is already wired.")
		a.Out.Result(result)
		return nil
	}
	for _, change := range plan.Changes {
		a.Out.Human("%s", change.Diff)
	}
	if plan.Command != nil {
		result.Install = plan.Command
		a.Out.Human("Dependency: %s", strings.Join(plan.Command, " "))
	}
	if dirty := uncommitted(dir, plan.Changes); len(dirty) > 0 {
		a.Out.Warn("uncommitted_changes", "these files have uncommitted changes and will be edited: "+strings.Join(dirty, ", "))
	}
	if opts.dryRun {
		a.Out.Result(result)
		return nil
	}
	chosen, install, err := selectChanges(a, opts, plan)
	if err != nil {
		return err
	}
	for _, change := range chosen {
		if isEnvFile(change.Path) {
			return output.Fail("local_error", "refusing to write the environment file %s", change.Path)
		}
		if err := writeChange(dir, change); err != nil {
			return output.Internal(err)
		}
		change.Applied = true
		a.Out.Notice("wrote %s", change.Path)
	}
	if install && !opts.noInstall {
		a.Out.Notice("running %s", strings.Join(plan.Command, " "))
		if err := Runner(dir, plan.Command, os.Stdout, os.Stderr); err != nil {
			return (&output.Error{Code: "local_error", Message: strings.Join(plan.Command, " ") + " failed: " + err.Error()}).WithNext(
				output.Next{Command: strings.Join(plan.Command, " "), Reason: "install the SDK by hand and run init again"})
		}
	}
	result.Next = nextSteps(a, project, settings, plan, install && !opts.noInstall)
	for _, line := range result.Next {
		a.Out.Human("%s", line)
	}
	a.Out.Result(result)
	return nil
}

func nextSteps(a *app.App, project *Project, settings Settings, plan *Plan, installed bool) []string {
	steps := []string{}
	if plan.Command != nil && !installed {
		steps = append(steps, "Install the SDK: "+strings.Join(plan.Command, " "))
	}
	steps = append(steps, plan.Notes...)
	if settings.DevMode {
		command := a.Name + " dev"
		if settings.Product != "prod_dev" {
			command += " --product " + settings.Product
		}
		steps = append(steps, "Start the local license server: "+command+" (it prints the license key to activate with)")
	}
	steps = append(steps, "Run your app and wait for the first verify in the dashboard.")
	return steps
}

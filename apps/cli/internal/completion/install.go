package completion

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

var shells = []string{"bash", "zsh", "fish", "powershell"}

type plan struct {
	shell string
	file  string
	line  string
}

func DetectShell(a *app.App) string {
	if runtime.GOOS == "windows" {
		return "powershell"
	}
	name := filepath.Base(a.Getenv("SHELL"))
	for _, shell := range shells {
		if name == shell || (shell == "powershell" && name == "pwsh") {
			return shell
		}
	}
	return ""
}

func planFor(a *app.App, shell string) (plan, error) {
	home, err := os.UserHomeDir()
	if value := a.Getenv("HOME"); value != "" {
		home, err = value, nil
	}
	if err != nil {
		return plan{}, output.Internal(err)
	}
	switch shell {
	case "zsh":
		return plan{shell, filepath.Join(home, ".zshrc"), "source <(" + a.Name + " completion zsh)"}, nil
	case "bash":
		return plan{shell, filepath.Join(home, ".bashrc"), "source <(" + a.Name + " completion bash)"}, nil
	case "fish":
		return plan{shell, filepath.Join(home, ".config", "fish", "completions", a.Name+".fish"), a.Name + " completion fish | source"}, nil
	case "powershell":
		profile := filepath.Join(home, ".config", "powershell", "Microsoft.PowerShell_profile.ps1")
		if runtime.GOOS == "windows" {
			profile = filepath.Join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1")
		}
		return plan{shell, profile, a.Name + " completion powershell | Out-String | Invoke-Expression"}, nil
	}
	return plan{}, &output.Error{Code: "invalid_flag", Message: "choose a shell: " + a.Name + " completion install <bash|zsh|fish|powershell>", Candidates: shells, Exit: 2}
}

func markers(a *app.App) (string, string) {
	return "# " + a.Name + " completion", "# " + a.Name + " completion end"
}

func withBlock(a *app.App, current string, line string) string {
	start, end := markers(a)
	block := start + "\n" + line + "\n" + end + "\n"
	from := strings.Index(current, start+"\n")
	to := strings.Index(current, end+"\n")
	if from >= 0 && to > from {
		return current[:from] + block + current[to+len(end)+1:]
	}
	if current != "" && !strings.HasSuffix(current, "\n") {
		current += "\n"
	}
	return current + block
}

func IsInstalled(a *app.App) bool {
	shell := DetectShell(a)
	if shell == "" {
		return true
	}
	target, err := planFor(a, shell)
	if err != nil {
		return true
	}
	data, err := os.ReadFile(target.file)
	start, _ := markers(a)
	return err == nil && bytes.Contains(data, []byte(start+"\n"))
}

func hasBashCompletion() bool {
	for _, path := range []string{"/usr/share/bash-completion/bash_completion", "/etc/bash_completion", "/opt/homebrew/etc/profile.d/bash_completion.sh", "/usr/local/etc/profile.d/bash_completion.sh"} {
		if _, err := os.Stat(path); err == nil {
			return true
		}
	}
	return false
}

func Install(a *app.App, shell string) (string, error) {
	target, err := planFor(a, shell)
	if err != nil {
		return "", err
	}
	a.Out.Notice("This adds to %s:\n  %s", target.file, target.line)
	confirmed, err := a.Confirm("Install the completion of "+a.Name+" for "+shell+"?", true, output.Next{Command: a.Name + " completion " + shell, Reason: "print the script and install it by hand"})
	if err != nil {
		return "", err
	}
	if !confirmed {
		return "", &output.Error{Code: "confirmation_required", Message: "nothing changed"}
	}
	current, err := os.ReadFile(target.file)
	if err != nil && !os.IsNotExist(err) {
		return "", output.Internal(err)
	}
	if err := os.MkdirAll(filepath.Dir(target.file), 0o755); err != nil {
		return "", output.Internal(err)
	}
	if err := os.WriteFile(target.file, []byte(withBlock(a, string(current), target.line)), 0o644); err != nil {
		return "", output.Internal(err)
	}
	if shell == "bash" && !hasBashCompletion() {
		a.Out.Warn("bash_completion_missing", "the completion of bash needs the bash-completion package; install it with your package manager")
	}
	a.Out.Notice("Installed in %s; open a new terminal to use it", target.file)
	return target.file, nil
}

func Offer(a *app.App) {
	if !a.CanPrompt() || IsInstalled(a) {
		return
	}
	_, _ = Install(a, DetectShell(a))
}

func script(root *cobra.Command, shell string, w io.Writer) error {
	switch shell {
	case "bash":
		return root.GenBashCompletionV2(w, true)
	case "zsh":
		return root.GenZshCompletion(w)
	case "fish":
		return root.GenFishCompletion(w, true)
	}
	return root.GenPowerShellCompletionWithDesc(w)
}

func Command(a *app.App) *cobra.Command {
	command := &cobra.Command{
		Use:         "completion",
		Short:       "Shell completion: install it, or print the script of a shell",
		Annotations: map[string]string{"output": output.KindText},
	}
	install := &cobra.Command{
		Use:       "install [shell]",
		Short:     "Detect the shell and add the completion to its startup file",
		Args:      cobra.MaximumNArgs(1),
		ValidArgs: shells,
		RunE: func(cmd *cobra.Command, args []string) error {
			shell := DetectShell(a)
			if len(args) == 1 {
				shell = args[0]
			}
			file, err := Install(a, shell)
			if err != nil {
				return err
			}
			a.Out.Result(map[string]any{"shell": shell, "file": file})
			return nil
		},
	}
	command.AddCommand(install)
	for _, shell := range shells {
		command.AddCommand(&cobra.Command{
			Use:   shell,
			Short: "Print the completion script for " + shell,
			Args:  cobra.NoArgs,
			RunE: func(cmd *cobra.Command, args []string) error {
				return script(cmd.Root(), shell, a.Stdout)
			},
		})
	}
	return command
}

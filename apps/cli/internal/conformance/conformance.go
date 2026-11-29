package conformance

import (
	"embed"
	"fmt"
	"io/fs"
	"slices"
	"strconv"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
	runner "marquekey.com/go/format/conformance"
)

const devRootFlag = "--dev-root-command"

//go:embed vectors/v1
var embedded embed.FS

type Category struct {
	Category string `json:"category"`
	Total    int    `json:"total"`
	Passed   int    `json:"passed"`
	Failed   int    `json:"failed"`
	TimedOut int    `json:"timedOut"`
	Skipped  int    `json:"skipped"`
}

type Diff struct {
	Field    string `json:"field"`
	Expected string `json:"expected"`
	Actual   string `json:"actual"`
}

type Failure struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Status   string `json:"status"`
	Diffs    []Diff `json:"diffs"`
}

type Result struct {
	Total      int        `json:"total"`
	Passed     int        `json:"passed"`
	Failed     int        `json:"failed"`
	TimedOut   int        `json:"timedOut"`
	Skipped    int        `json:"skipped"`
	Categories []Category `json:"categories"`
}

func EmbeddedVectors() ([]runner.Vector, error) {
	sub, err := fs.Sub(embedded, "vectors/v1")
	if err != nil {
		return nil, err
	}
	return runner.LoadVectorsFS(sub)
}

func Categories(report runner.Report) []Category {
	byName := map[string]*Category{}
	var names []string
	for _, result := range report.Results {
		category, ok := byName[result.Category]
		if !ok {
			category = &Category{Category: result.Category}
			byName[result.Category] = category
			names = append(names, result.Category)
		}
		category.Total++
		switch result.Status {
		case runner.StatusPassed:
			category.Passed++
		case runner.StatusFailed:
			category.Failed++
		case runner.StatusTimeout:
			category.TimedOut++
		case runner.StatusSkipped:
			category.Skipped++
		}
	}
	slices.Sort(names)
	categories := make([]Category, 0, len(names))
	for _, name := range names {
		categories = append(categories, *byName[name])
	}
	return categories
}

func Summarize(report runner.Report) Result {
	return Result{
		Total:      report.Total,
		Passed:     report.Passed,
		Failed:     report.Failed,
		TimedOut:   report.TimedOut,
		Skipped:    report.Skipped,
		Categories: Categories(report),
	}
}

func Failures(report runner.Report) []any {
	failures := []any{}
	for _, result := range report.Results {
		if result.Status == runner.StatusPassed {
			continue
		}
		diffs := make([]Diff, 0, len(result.Diffs))
		for _, diff := range result.Diffs {
			diffs = append(diffs, Diff(diff))
		}
		failures = append(failures, Failure{ID: result.ID, Category: result.Category, Status: string(result.Status), Diffs: diffs})
	}
	return failures
}

func FormatText(report runner.Report) string {
	text := ""
	for _, category := range Categories(report) {
		text += fmt.Sprintf("%-12s passed %d/%d, failed %d, timed out %d, skipped %d\n",
			category.Category, category.Passed, category.Total, category.Failed, category.TimedOut, category.Skipped)
	}
	return text + "\n" + runner.FormatReport(report)
}

func selectCategories(vectors []runner.Vector, wanted []string) ([]runner.Vector, error) {
	if len(wanted) == 0 {
		return vectors, nil
	}
	var known []string
	for _, vector := range vectors {
		if !slices.Contains(known, vector.Category) {
			known = append(known, vector.Category)
		}
	}
	slices.Sort(known)
	for _, name := range wanted {
		if !slices.Contains(known, name) {
			return nil, &output.Error{Code: "invalid_flag", Message: "unknown category " + strconv.Quote(name) + " in --categories", Candidates: known}
		}
	}
	selected := []runner.Vector{}
	for _, vector := range vectors {
		if slices.Contains(wanted, vector.Category) {
			selected = append(selected, vector)
		}
	}
	return selected, nil
}

func splitCommands(args []string) (runner.Command, *runner.Command, error) {
	command := args
	split := slices.Index(args, devRootFlag)
	if split >= 0 {
		command = args[:split]
	}
	if len(command) == 0 {
		return runner.Command{}, nil, output.Fail("invalid_flag", "missing the verifier executable")
	}
	verifier := runner.Command{Path: command[0], Args: command[1:]}
	if split < 0 {
		return verifier, nil, nil
	}
	tail := args[split+1:]
	if len(tail) == 0 {
		return verifier, nil, output.Fail("invalid_flag", "missing the executable after %s", devRootFlag)
	}
	return verifier, &runner.Command{Path: tail[0], Args: tail[1:]}, nil
}

func load(directory string) ([]runner.Vector, error) {
	if directory == "" {
		vectors, err := EmbeddedVectors()
		if err != nil {
			return nil, output.Internal(err)
		}
		return vectors, nil
	}
	vectors, err := runner.LoadVectors(directory)
	if err != nil {
		return nil, output.Fail("local_error", "cannot read the vectors in %s: %v", directory, err)
	}
	return vectors, nil
}

func Command(a *app.App) *cobra.Command {
	var vectorsDir string
	var categories []string
	var timeout time.Duration
	cmd := &cobra.Command{
		Use:   "conformance [flags] <executable> [args...] [--dev-root-command <executable> [args...]]",
		Short: "Run the format test vectors against a license verifier",
		Long: "Runs the verifier once, sends it every test vector as JSON Lines on stdin and compares its replies.\n" +
			"Flags go before the executable; everything after it is passed to the verifier.\n" +
			"Exits with 12 when a vector of the requested categories does not pass.",
		Args: cobra.MinimumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if timeout <= 0 {
				return output.Fail("invalid_flag", "--timeout must be positive")
			}
			verifier, devRoot, err := splitCommands(args)
			if err != nil {
				return err
			}
			vectors, err := load(vectorsDir)
			if err != nil {
				return err
			}
			if vectors, err = selectCategories(vectors, categories); err != nil {
				return err
			}
			report := runner.Run(runner.Options{Vectors: vectors, Verifier: verifier, DevRootVerifier: devRoot, Timeout: timeout})
			a.Out.Human("%s", FormatText(report))
			if report.Total > 0 && report.Passed == report.Total {
				a.Out.Result(Summarize(report))
				return nil
			}
			failure := &output.Error{
				Code:    "conformance_failed",
				Message: fmt.Sprintf("%d of %d vectors did not pass", report.Total-report.Passed, report.Total),
				Issues:  Failures(report),
			}
			if report.Skipped > 0 && devRoot == nil {
				failure.Next = []output.Next{{
					Command: a.Name + " conformance <executable> " + devRootFlag + " <executable>",
					Reason:  "run the dev-root vectors with the verifier build that accepts the development root",
				}}
			}
			return failure
		},
	}
	cmd.Flags().SetInterspersed(false)
	flags := cmd.Flags()
	flags.StringVar(&vectorsDir, "vectors", "", "read the vectors from this directory instead of the ones built into the CLI")
	flags.StringSliceVar(&categories, "categories", nil, "comma-separated categories to run (default all)")
	flags.DurationVar(&timeout, "timeout", runner.DefaultTimeout, "time each vector has to answer")
	return cmd
}

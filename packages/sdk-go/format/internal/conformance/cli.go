package conformance

import (
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const usage = "usage: conformance [--vectors <dir>] [--timeout <ms>] [--filter <prefix>] <executable> [args...] [--dev-root-command <executable> [args...]]"

const devRootFlag = "--dev-root-command"

type usageError string

func defaultVectorsDir() string {
	directory, err := os.Getwd()
	if err != nil {
		return filepath.Join("vectors", "v1")
	}
	for {
		candidate := filepath.Join(directory, "packages", "format", "vectors", "v1")
		if _, err := os.Stat(filepath.Join(candidate, "index.json")); err == nil {
			return candidate
		}
		parent := filepath.Dir(directory)
		if parent == directory {
			return filepath.Join("vectors", "v1")
		}
		directory = parent
	}
}

var (
	jsDecimal  = regexp.MustCompile(`^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$`)
	jsInfinity = regexp.MustCompile(`^[+-]?Infinity$`)
	jsRadix    = regexp.MustCompile(`^0([xX][0-9a-fA-F]+|[oO][0-7]+|[bB][01]+)$`)
)

func jsNumberOf(text string) float64 {
	trimmed := strings.TrimSpace(text)
	switch {
	case trimmed == "":
		return 0
	case jsInfinity.MatchString(trimmed):
		return math.Inf(1)
	case jsRadix.MatchString(trimmed):
		base := map[byte]int{'x': 16, 'X': 16, 'o': 8, 'O': 8, 'b': 2, 'B': 2}[trimmed[1]]
		value, err := strconv.ParseUint(trimmed[2:], base, 64)
		if err != nil {
			return math.Inf(1)
		}
		return float64(value)
	case jsDecimal.MatchString(trimmed):
		value, _ := strconv.ParseFloat(trimmed, 64)
		return value
	}
	return math.NaN()
}

type arguments struct {
	vectorsDir string
	timeout    time.Duration
	filter     string
	verifier   Command
	devRoot    *Command
}

func parseArgs(argv []string) (arguments, usageError) {
	args := arguments{vectorsDir: defaultVectorsDir(), timeout: DefaultTimeout}
	index := 0
	for index < len(argv) && strings.HasPrefix(argv[index], "--") && argv[index] != devRootFlag {
		flag := argv[index]
		if index+1 >= len(argv) {
			return args, usageError("missing value for " + flag)
		}
		value := argv[index+1]
		switch flag {
		case "--vectors":
			args.vectorsDir = value
		case "--timeout":
			milliseconds := jsNumberOf(value)
			if math.IsNaN(milliseconds) || math.IsInf(milliseconds, 0) || milliseconds != math.Trunc(milliseconds) || milliseconds <= 0 {
				return args, usageError("--timeout must be a positive integer")
			}
			args.timeout = time.Duration(min(milliseconds, float64(math.MaxInt64)/float64(time.Millisecond))) * time.Millisecond
		case "--filter":
			args.filter = value
		default:
			return args, usageError("unknown flag " + flag)
		}
		index += 2
	}
	rest := argv[index:]
	command := rest
	split := slices.Index(rest, devRootFlag)
	if split >= 0 {
		command = rest[:split]
	}
	if len(command) == 0 {
		return args, usageError("missing verifier command")
	}
	args.verifier = Command{Path: command[0], Args: command[1:]}
	if split >= 0 {
		tail := rest[split+1:]
		if len(tail) == 0 {
			return args, usageError("missing command after " + devRootFlag)
		}
		args.devRoot = &Command{Path: tail[0], Args: tail[1:]}
	}
	return args, ""
}

func Main(argv []string, stdout, stderr io.Writer) int {
	args, failure := parseArgs(argv)
	if failure != "" {
		fmt.Fprintf(stderr, "%s\n%s\n", failure, usage)
		return 2
	}
	vectors, err := LoadVectors(args.vectorsDir)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return 1
	}
	selected := vectors[:0]
	for _, vector := range vectors {
		if strings.HasPrefix(vector.ID, args.filter) {
			selected = append(selected, vector)
		}
	}
	report := Run(Options{Vectors: selected, Verifier: args.verifier, DevRootVerifier: args.devRoot, Timeout: args.timeout})
	fmt.Fprintf(stdout, "%s\n", FormatReport(report))
	if report.Passed == report.Total && report.Total > 0 {
		return 0
	}
	return 1
}

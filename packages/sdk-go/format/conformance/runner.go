package conformance

import (
	"io/fs"

	"marquekey.com/go/format/internal/conformance"
)

const DefaultTimeout = conformance.DefaultTimeout

type (
	Command      = conformance.Command
	Vector       = conformance.Vector
	Status       = conformance.Status
	FieldDiff    = conformance.FieldDiff
	VectorResult = conformance.VectorResult
	Report       = conformance.Report
	Options      = conformance.Options
)

const (
	StatusPassed  = conformance.StatusPassed
	StatusFailed  = conformance.StatusFailed
	StatusTimeout = conformance.StatusTimeout
	StatusSkipped = conformance.StatusSkipped
)

func LoadVectors(directory string) ([]Vector, error) {
	return conformance.LoadVectors(directory)
}

func LoadVectorsFS(fsys fs.FS) ([]Vector, error) {
	return conformance.LoadVectorsFS(fsys)
}

func Run(options Options) Report {
	return conformance.Run(options)
}

func FormatReport(report Report) string {
	return conformance.FormatReport(report)
}

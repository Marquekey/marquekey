package conformance

import (
	"io"

	"marquekey.com/go/format/internal/conformance"
)

func ServeAdapter(in io.Reader, out io.Writer) error {
	return conformance.ServeAdapter(in, out)
}

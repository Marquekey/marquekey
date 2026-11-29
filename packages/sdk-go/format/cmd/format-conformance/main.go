package main

import (
	"os"

	"marquekey.com/go/format/internal/conformance"
)

func main() {
	os.Exit(conformance.Main(os.Args[1:], os.Stdout, os.Stderr))
}

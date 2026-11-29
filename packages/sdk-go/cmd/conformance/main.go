package main

import (
	"fmt"
	"os"

	"marquekey.com/go/format/conformance"
)

func main() {
	if err := conformance.ServeAdapter(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

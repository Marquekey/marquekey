package main

import (
	"fmt"
	"os"

	"github.com/sigstore/sigstore-go/pkg/root"
)

func main() {
	trusted, err := root.FetchTrustedRoot()
	if err == nil {
		var encoded []byte
		encoded, err = trusted.MarshalJSON()
		if err == nil {
			err = os.WriteFile(os.Args[1], encoded, 0o644)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"time"
)

const (
	defaultState  = "/var/lib/marquekey-relay"
	defaultListen = ":8443"
	stateEnv      = "MARQUEKEY_RELAY_STATE"
	usage         = `usage: marquekey-relay <command> [flags]

  init                  create the state folder and the relay key, and print the public key
  configure <file>      install the config downloaded from GET /v1/relays/{id}/config
  serve                 answer the instances of the isolated network
  status                show pending requests and warn about old ones
  export [file]         write a .mkbatch with the pending requests (standard output by default)
  import <file>         store the answer .mkbatch of the license server

flags:
  --state <folder>      state folder (MARQUEKEY_RELAY_STATE, default ` + defaultState + `)
  --listen <address>    serve: listen address (default ` + defaultListen + `)
  --tls-cert <file>     serve: TLS certificate
  --tls-key <file>      serve: TLS private key
  --all                 export: include the requests that were already exported
`
)

type options struct {
	state    string
	listen   string
	tlsCert  string
	tlsKey   string
	all      bool
	argument string
}

func optionsOf(args []string) (options, error) {
	state := os.Getenv(stateEnv)
	if state == "" {
		state = defaultState
	}
	parsed := options{}
	flags := flag.NewFlagSet("marquekey-relay", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.StringVar(&parsed.state, "state", state, "")
	flags.StringVar(&parsed.listen, "listen", defaultListen, "")
	flags.StringVar(&parsed.tlsCert, "tls-cert", "", "")
	flags.StringVar(&parsed.tlsKey, "tls-key", "", "")
	flags.BoolVar(&parsed.all, "all", false, "")
	if err := flags.Parse(args); err != nil {
		return parsed, err
	}
	if flags.NArg() > 1 {
		return parsed, errors.New("too many arguments")
	}
	parsed.argument = flags.Arg(0)
	return parsed, nil
}

func run(args []string, stdout io.Writer, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("a command is required")
	}
	parsed, err := optionsOf(args[1:])
	if err != nil {
		return err
	}
	switch args[0] {
	case "init":
		return runInit(parsed, stdout)
	case "configure":
		return runConfigure(parsed, stdout)
	case "serve":
		return runServe(parsed, stderr)
	case "status":
		return runStatus(parsed, stdout)
	case "export":
		return runExport(parsed, stdout, stderr)
	case "import":
		return runImport(parsed, stdout)
	}
	return fmt.Errorf("unknown command %q", args[0])
}

func openRelay(parsed options) (*relay, error) {
	state := &store{dir: parsed.state}
	config, err := state.readConfig()
	if err != nil {
		return nil, err
	}
	if err := state.prepare(time.Now().Unix()); err != nil {
		return nil, err
	}
	key, err := state.readKey()
	if err != nil {
		return nil, err
	}
	return &relay{store: state, config: config, key: key, now: time.Now}, nil
}

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "marquekey-relay: %v\n\n%s", err, usage)
		os.Exit(1)
	}
}

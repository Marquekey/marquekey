<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src=".github/assets/logo-light.svg" alt="Marquekey" width="96" height="96">
  </picture>
</p>

<h1 align="center">Marquekey</h1>

<p align="center">Licensing for software that runs on your customer's infrastructure.</p>

Marquekey issues signed licenses that your software verifies offline, manages activations, and sells through a whitelabel store and customer portal. It runs on your own server with one command, or as a hosted cloud.

- Website: [marquekey.com](https://marquekey.com)
- Documentation: [docs.marquekey.com](https://docs.marquekey.com)

## What it does

- **Signed licenses verified offline.** Your product checks a signed document against public keys it embeds. No call home is needed to start.
- **Activations and seats.** Per instance, floating leases, offline activation and transfer between machines.
- **Test and live modes.** Separate roots, keys, customers, webhooks and Stripe accounts.
- **Store and portal.** A whitelabel Client Store and Client Portal with your brand and domain, plus trials, payment links and Stripe billing.
- **Resellers and usage.** Reseller catalogs, usage metering and usage-based billing.
- **Developer tools.** SDKs, a CLI (`init`, `dev`, `codegen`, `listen`), an MCP server for AI agents, webhooks and a public API.

## Get started

Install a self-hosted server (Docker and Postgres, with Caddy for TLS):

```sh
curl -fsSL https://get.marquekey.com | sh
```

Add licensing to your product:

| Language | Package |
|---|---|
| TypeScript and JavaScript | `npm install @marquekey/sdk` |
| Go | `go get marquekey.com/go` |
| Python (offline verification) | [`packages/sdk-py`](packages/sdk-py) |

Install the CLI:

```sh
npm install --global @marquekey/cli
brew install marquekey/tap/marquekey
```

The CLI ships for Linux (x64 and arm64) and macOS on Apple silicon. The quickstarts for each framework are in the [documentation](https://docs.marquekey.com).

## Development

You need [Bun](https://bun.sh), Docker, and Go (the version in `go.work`).

```sh
bun install
bun run dev:up       # Postgres and Mailpit
bun run db:migrate
bun run db:seed      # sample vendor with users, products and plans
bun run dev          # API
bun run dev:web      # dashboard
```

`bun run lint`, `bun run typecheck` and `bun run test` run the checks. [CONTRIBUTING.md](CONTRIBUTING.md) has the full setup, and [AGENTS.md](AGENTS.md) has the conventions of the codebase.

## Contributing and community

- [CONTRIBUTING.md](CONTRIBUTING.md): how to set up, sign off your commits (DCO) and open a pull request.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): how we expect everyone to behave.
- [GOVERNANCE.md](GOVERNANCE.md): how decisions and releases are made.
- [SECURITY.md](SECURITY.md): how to report a vulnerability. Please don't open a public issue for it.

## License

Marquekey is open source under the [Apache License 2.0](LICENSE.md). Files inside folders named `enterprise` are under the [Marquekey Enterprise License](LICENSE_ENTERPRISE.md), and [`packages/format`](packages/format) has its own licenses for the specification and the vectors. See [NOTICE](NOTICE) for attributions.

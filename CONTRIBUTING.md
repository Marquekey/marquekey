# Contributing to Marquekey

Thanks for helping. This page covers licensing, how to set up a development environment and what we expect in a pull request.

## License and sign-off (DCO)

The code is licensed under Apache 2.0, except for the `enterprise` folders (see [`LICENSE.md`](LICENSE.md)). There is no CLA. Instead, every commit must carry a `Signed-off-by` line that certifies the [Developer Certificate of Origin](https://developercertificate.org/), with your name and email:

```sh
git commit -s
```

A pull request with unsigned commits is not merged. To sign commits you already made, run `git rebase --signoff <base>` and then `git push --force-with-lease`.

## Enterprise code

In v1 we do not accept external changes to any `enterprise` folder. That code is under the Marquekey Enterprise License ([`LICENSE_ENTERPRISE.md`](LICENSE_ENTERPRISE.md)) and `CODEOWNERS` requires the owner's review. Open an issue with your request and we will implement it. The SDKs, the format, the contracts and the CLI are Apache 2.0 without exceptions and never contain enterprise code.

## Development setup

Requirements: [Bun](https://bun.sh), Docker, and Go (the version in `go.work`).

```sh
bun install
bun run dev:up      # Postgres and Mailpit with Docker
bun run db:migrate
bun run db:seed
bun run dev         # API
bun run dev:web     # Store Dashboard
```

Other useful scripts:

| Script | What it does |
|---|---|
| `bun run dev:docs` | Runs the docs site |
| `bun run dev:website` | Runs the marketing site |
| `bun run dev:down` | Stops the Docker services |
| `bun run db:generate` | Generates a migration from the schema changes |
| `bun run db:reset` | Resets the development database |
| `bun run build` | Builds the apps |

## Before you open a pull request

- Run `bun run lint` and `bun run typecheck`.
- Run the tests for what you changed: `bun test <file>` inside the package, or `bun run test` in the package. Run `bun run --filter @marquekey/i18n compile` before running the API or an app. For Go modules, run `go test ./...` inside each module listed in `go.work`.
- Keep user-facing text translatable (`en`, `es` and `pt-BR`; see [`packages/i18n`](packages/i18n/README.md)).
- Do not add code comments. Explain the reasoning in the pull request description instead.
- If you changed the database schema, run `bun run db:generate` and include the migration.
- Never report a vulnerability in an issue or a pull request. See [`SECURITY.md`](SECURITY.md).

## Changes to the format

The signed license format (`packages/format`, `SPEC.md`) has its own process ([`GOVERNANCE.md`](GOVERNANCE.md)). Propose a change in an issue with the `format` label. Include the motivation, the normative change to `SPEC.md` and the new or changed test vectors in `packages/format/vectors/`. Without vectors the change is not reviewed. The reference verifiers in TypeScript and Go must pass conformance (`bun run conformance:format`) in the same pull request.

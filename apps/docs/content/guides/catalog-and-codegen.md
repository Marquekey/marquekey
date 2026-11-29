---
title: Catalog and codegen
description: Generate typed features, limits and metadata from your product catalog so a typo does not compile.
---

The catalog of a product lists its features, limits and the schema of its metadata. `marquekey codegen` turns it into types for your code.

## Generate

```bash
marquekey codegen
marquekey codegen --lang go --package main
marquekey codegen --from marquekey.catalog.json
```

The first form reads the catalog from your server. `--from` reads an exported file, so CI can generate without a network or a credential. TypeScript output goes to `src/marquekey.gen.ts` by default and Go output to `marquekey_gen.go`; `--out` changes the path.

## What you get

For TypeScript, the types `Feature`, `LimitKey`, `Metadata` and `Catalog`, and a `catalog` constant. Pass the type as the generic and the constant as the `catalog` option of `load`:

```ts
import { catalog, type Catalog } from "./marquekey.gen";

const license = await Marquekey.load<Catalog>({ product, publicKey, server, catalog });
license.has("sso");
```

With the generic, `license.has("ssso")` does not compile. Without it the SDK accepts any string. The `catalog` option is what turns on the runtime check of the metadata (see below): the generic alone only types your code. For Go you get constants such as `FeatureSSO` and `LimitSeats` and a `Metadata` struct. A feature you archived is generated as deprecated, so your editor warns you before it disappears.

## Metadata

If the product defines a metadata schema, `license.metadata` is typed from it. In TypeScript, when you pass `catalog` to `load`, the SDK also checks the metadata at runtime. If the document was signed with another schema version, or the data does not fit the schema, it delivers the metadata anyway and reports the warning `metadata_schema_mismatch`; run `marquekey codegen` to refresh the types. Without `catalog` the SDK never checks and never warns. The Go SDK has no `catalog` option: it does not validate metadata and never reports that warning, so validate the `Metadata` struct yourself.

## Keep the file fresh in CI

```bash
marquekey codegen --check --from marquekey.catalog.json
```

`--check` generates in memory and compares with your file. A difference exits with code 12 and the error `catalog_drift`. Export the catalog into your repository once, so the check needs no credential:

```bash
marquekey products catalog export --out marquekey.catalog.json
```

Use `--out`: redirecting the output of the command to a file writes the JSON document of the CLI around the catalog, which `codegen --from` does not read.

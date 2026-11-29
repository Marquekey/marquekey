import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const SPEC_PAGE = "format/spec";
export const VECTORS_PAGE = "format/vectors";
const SPEC_FILE = "packages/format/SPEC.md";
const INDEX_FILE = "packages/format/vectors/v1/index.json";
const TITLE_LINE = /^# .*\n+/;

const IndexSchema = z.object({
  version: z.string(),
  vectors: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      fabricated: z.boolean().optional(),
      build: z.string().optional(),
    }),
  ),
});

const CATEGORY_MEANING: Record<string, string> = {
  valid: "Licenses that verify and are in force.",
  grace: "Licenses past their expiry that are still inside the grace period.",
  expired: "Licenses that are past grace or whose issuer was revoked.",
  errors: "Documents a verifier must reject, one per error code and per edge case of parsing.",
  requests: "Signed activation, refresh, deactivation, trial and instance requests, and the `MK-SIG1` canon.",
  revocation: "Revocation lists and how they update the stored state.",
  artifacts: "Artifact manifests: files, channels, rollback rules and capability checks.",
  composite:
    "The composite `mldsa65-ed25519` signature on its own: keys, lengths, both halves and every signature domain.",
};

export async function specPage(repoRoot: string): Promise<string> {
  const text = await readFile(join(repoRoot, SPEC_FILE), "utf8");
  return [
    "---",
    "title: Format specification",
    "description: The normative text of the Marquekey open license format, version 1.",
    "---",
    "",
    text.replace(TITLE_LINE, ""),
  ].join("\n");
}

export async function vectorsPage(repoRoot: string): Promise<string> {
  const index = IndexSchema.parse(JSON.parse(await readFile(join(repoRoot, INDEX_FILE), "utf8")));
  const counts = new Map<string, number>();
  for (const vector of index.vectors) {
    counts.set(vector.category, (counts.get(vector.category) ?? 0) + 1);
  }
  const rows = [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, count]) => `| \`${category}\` | ${count} | ${CATEGORY_MEANING[category] ?? ""} |`);
  const fabricated = index.vectors.filter((vector) => vector.fabricated).length;
  const devRoot = index.vectors.filter((vector) => vector.build === "dev-root").length;
  return [
    "---",
    "title: Test vectors",
    "description: The conformance vectors of the license format, how to download them and what each category covers.",
    "---",
    "",
    `The vectors define correct behavior. When the specification and a vector disagree, the vector is the intended behavior. This release ships ${index.vectors.length} vectors in version \`${index.version}\`, dedicated to the public domain (CC0 1.0), so you can copy them into your own repository.`,
    "",
    "## Download",
    "",
    '- Any server answers `GET /v1/dev/vectors` without credentials. The response is one JSON document, `{ "version": "v1", "files": { "<path>": <parsed file> } }`, with `index.json`, `keys.json` and every vector file by relative path. It carries an `ETag`, so poll it with `If-None-Match`.',
    "- The `marquekey` command line tool embeds the same vectors: `marquekey conformance` runs them against your verifier without downloading anything.",
    "- The source is the folder `packages/format/vectors/v1` of the repository.",
    "",
    "```bash",
    "curl -s https://licenses.marquekey.com/v1/dev/vectors > vectors.json",
    "```",
    "",
    "## Categories",
    "",
    "| Category | Vectors | What it covers |",
    "|---|---|---|",
    ...rows,
    "",
    "## Keys and special vectors",
    "",
    `- Every key in the vectors comes from a public seed, \`SHA-256("marquekey-vectors/v1/" + name)\`. They are compromised on purpose: never use them outside tests.`,
    `- ${fabricated} vectors are marked \`fabricated\`: their bytes cannot come from a signer (non canonical signatures, small order keys) and each carries the recipe that builds it.`,
    `- ${devRoot} vectors carry \`build: "dev-root"\`: run them with the development build of your verifier. See the [conformance guide](/format/conformance).`,
    "",
    "## Use them",
    "",
    "Follow the [conformance guide](/format/conformance) to run them against a verifier you wrote, and list it in the [SDKs page](/sdks).",
    "",
  ].join("\n");
}

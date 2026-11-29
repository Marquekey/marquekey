import { fail } from "./claims.ts";
import { BUNDLE_PREFIX, BUNDLE_SEPARATOR, type BundleLeafTyp, ISSUER_TYP, REVOCATION_TYP } from "./grammar.ts";
import { utf8Length } from "./json.ts";
import { parseCompactJws } from "./jws.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { FormatError } from "./verifier-errors.ts";

export interface BundleParts {
  leafTyp: BundleLeafTyp;
  certificate: string;
  leaf: string;
  revocation?: string;
}

const BUNDLE_CHARACTERS = /^[A-Za-z0-9._~-]*$/;
const TRIMMED = new Set([" ", "\t", "\r", "\n"]);

function trimBundle(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && TRIMMED.has(text.charAt(start))) {
    start++;
  }
  while (end > start && TRIMMED.has(text.charAt(end - 1))) {
    end--;
  }
  return text.slice(start, end);
}

function splitBundle(text: string): string[] {
  if (typeof text !== "string") {
    fail();
  }
  const trimmed = trimBundle(text);
  if (utf8Length(trimmed) > FORMAT_LIMITS.bundleBytes) {
    fail("too_large");
  }
  const separator = trimmed.indexOf(BUNDLE_SEPARATOR);
  const prefix = separator === -1 ? trimmed : trimmed.slice(0, separator);
  if (prefix === "") {
    fail();
  }
  if (prefix !== BUNDLE_PREFIX) {
    fail("unsupported_version");
  }
  if (!BUNDLE_CHARACTERS.test(trimmed)) {
    fail();
  }
  const parts = trimmed.split(BUNDLE_SEPARATOR).slice(1);
  if (parts.length < 2 || parts.length > 3 || parts.includes("")) {
    fail();
  }
  return parts;
}

function checkPositions(parts: BundleParts, options: { ignoreBrokenRevocation: boolean }): void {
  parseCompactJws(parts.certificate, ISSUER_TYP);
  parseCompactJws(parts.leaf, parts.leafTyp);
  if (parts.revocation === undefined) {
    return;
  }
  try {
    parseCompactJws(parts.revocation, REVOCATION_TYP);
  } catch (error) {
    const isPositionError = error instanceof FormatError && error.code === "typ_mismatch";
    if (isPositionError || !options.ignoreBrokenRevocation) {
      throw error;
    }
  }
}

export function parseBundle(text: string, leafTyp: BundleLeafTyp): BundleParts {
  const [certificate = "", leaf = "", revocation] = splitBundle(text);
  const parts: BundleParts =
    revocation === undefined ? { leafTyp, certificate, leaf } : { leafTyp, certificate, leaf, revocation };
  checkPositions(parts, { ignoreBrokenRevocation: true });
  return parts;
}

export function formatBundle(parts: BundleParts): string {
  checkPositions(parts, { ignoreBrokenRevocation: false });
  const { certificate, leaf, revocation } = parts;
  const text = [BUNDLE_PREFIX, certificate, leaf, ...(revocation === undefined ? [] : [revocation])].join(
    BUNDLE_SEPARATOR,
  );
  if (text.length > FORMAT_LIMITS.bundleBytes) {
    fail("too_large");
  }
  return text;
}

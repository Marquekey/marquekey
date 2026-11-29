import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { generateKeyPair, keyThumbprintOf } from "./keys.ts";
import { ROOT_FILE_MAX_SUBS, type RootFile, type RootKey, rootFileOf, rootSignerOf } from "./root-key.ts";
import { signRevocationList } from "./sign.ts";

const LONGEST_SUB_PREFIX = "abcde_0";
const SUB_DIGITS = 25;

export function longestIssuerSubs(count: number, prefix = LONGEST_SUB_PREFIX): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(SUB_DIGITS, "0")}`);
}

export async function largestRootFile(input: {
  vendor: string;
  product: string;
  root: RootKey;
  now: number;
}): Promise<RootFile> {
  const subs = longestIssuerSubs(ROOT_FILE_MAX_SUBS);
  const issuerKid = await keyThumbprintOf((await generateKeyPair()).jwk.pub);
  const revocation = await signRevocationList(await rootSignerOf(input.root), {
    product: input.product,
    previousSeq: null,
    revoked: subs.slice(0, FORMAT_LIMITS.revocationEntries).map((kid) => ({ kid, at: input.now })),
    now: input.now,
  });
  return rootFileOf({
    vendor: input.vendor,
    product: input.product,
    root: input.root,
    revocation: revocation.token,
    subs,
    subKeys: new Map(subs.map((sub) => [sub, issuerKid])),
  });
}

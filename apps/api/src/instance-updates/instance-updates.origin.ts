import { readFileSync } from "node:fs";
import { RELEASE_REPOSITORY_PATTERN, UPDATES_URL_PATTERN } from "@marquekey/contracts/release-manifest";
import { z } from "zod";
import type { ReleaseOrigin } from "../infra/context.ts";

export const RELEASE_ORIGIN_FILE = new URL("../../release-origin.json", import.meta.url);

const blankIsNull = (pattern: RegExp) =>
  z.preprocess((value) => (value === "" ? null : value), z.string().regex(pattern).nullable());

const ReleaseOriginSchema = z.strictObject({
  updatesUrl: blankIsNull(UPDATES_URL_PATTERN),
  releaseRepository: blankIsNull(RELEASE_REPOSITORY_PATTERN),
});

export const NO_RELEASE_ORIGIN: ReleaseOrigin = { updatesUrl: null, repository: null };

export function readReleaseOrigin(file: URL = RELEASE_ORIGIN_FILE): ReleaseOrigin {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return NO_RELEASE_ORIGIN;
  }
  const origin = ReleaseOriginSchema.parse(JSON.parse(text));
  return { updatesUrl: origin.updatesUrl, repository: origin.releaseRepository };
}

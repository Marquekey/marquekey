import type { VerifiedCertificate } from "./certificate.ts";
import { fail, readId, readInteger, readObject, readOptionalInto, readPrintable } from "./claims.ts";
import {
  ARTIFACT_MANIFEST_TYP,
  ARTIFACT_SLUG,
  type DocumentMode,
  isInstallablePath,
  RELEASE_ID,
  SHA256_HEX,
  VERSION_MAX_BYTES,
} from "./grammar.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { type SigningKey, signAndReread } from "./jws.ts";
import {
  checkLeafDates,
  type LeafCommonClaims,
  type LeafContext,
  readLeafCommonClaims,
  verifyLeafEnvelope,
} from "./leaf.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import type { VerifierWarning } from "./verifier-errors.ts";

export type ArtifactFile = JsonObject & { path: string; size: number; sha256: string };

export interface ArtifactManifestClaims {
  iss: string;
  aud: string;
  mod: DocumentMode;
  sub: string;
  name: string;
  iat: number;
  nbf: number;
  exp: number;
  version: string;
  channel: string;
  pub: number;
  files: ArtifactFile[];
}

export type ArtifactManifestInput = Omit<ArtifactManifestClaims, "nbf"> & { nbf?: number };

export interface VerifiedArtifactManifest {
  claims: ArtifactManifestClaims;
  warnings: VerifierWarning[];
}

function readSlug(value: JsonValue | undefined): string {
  return typeof value === "string" && ARTIFACT_SLUG.test(value) ? value : fail();
}

function readFile(value: JsonValue): ArtifactFile {
  const entry = readObject(value);
  const { path, sha256 } = entry;
  if (typeof path !== "string" || !isInstallablePath(path)) {
    fail();
  }
  if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
    fail();
  }
  return { ...entry, path, size: readInteger(entry.size), sha256 };
}

function readArtifactManifestClaims(payload: JsonObject, common: LeafCommonClaims): ArtifactManifestClaims {
  const sub = readId(payload.sub);
  const dates = { iat: readInteger(payload.iat), nbf: 0, exp: readInteger(payload.exp) };
  dates.nbf = dates.iat;
  readOptionalInto(dates, payload, "nbf", readInteger);
  const { iat, nbf, exp } = dates;
  if (!RELEASE_ID.test(sub) || iat > exp || nbf > exp) {
    fail();
  }
  const name = readSlug(payload.name);
  const version = readPrintable(payload.version, VERSION_MAX_BYTES) || fail();
  const channel = readSlug(payload.channel);
  const pub = readInteger(payload.pub);
  if (!Array.isArray(payload.files)) {
    fail();
  }
  if (payload.files.length > FORMAT_LIMITS.manifestFiles) {
    fail("too_large");
  }
  const files = payload.files.map(readFile);
  if (new Set(files.map((file) => file.path.toLowerCase())).size !== files.length) {
    fail();
  }
  return { ...common, sub, name, iat, nbf, exp, version, channel, pub, files };
}

export async function verifyArtifactManifest(
  token: string,
  certificate: VerifiedCertificate,
  context: LeafContext,
): Promise<VerifiedArtifactManifest> {
  const { payload, common } = await verifyLeafEnvelope(token, ARTIFACT_MANIFEST_TYP, certificate, context.config);
  const claims = readArtifactManifestClaims(payload, common);
  return { claims, warnings: checkLeafDates(claims, certificate.claims, context) };
}

export async function signArtifactManifest(
  claims: ArtifactManifestInput,
  issuerPrivateKey: SigningKey,
): Promise<string> {
  const document = { typ: ARTIFACT_MANIFEST_TYP, kid: claims.iss, payload: { ...claims } };
  const signed = await signAndReread(document, issuerPrivateKey, (payload) =>
    readArtifactManifestClaims(payload, readLeafCommonClaims(payload)),
  );
  return signed.token;
}

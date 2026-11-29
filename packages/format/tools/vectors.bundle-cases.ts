import { sign as signNode } from "node:crypto";
import { COMPOSITE_ALGORITHM, GROUP_ORDER } from "../src/composite.ts";
import { encodeBase64url, utf8 } from "../src/encoding.ts";
import { FORMAT_LIMITS } from "../src/limits.ts";
import { signCertificate, signLicense, signRevocation } from "../src/sign.ts";
import {
  alterSignature,
  bundleVector,
  DAY,
  errorVector,
  headerOf,
  ISSUER_SUB,
  licenseBundle,
  NOW,
  OTHER_ISSUER_SUB,
  rawBundle,
  sha256Base64url,
  signJwsBytes,
  signJwsText,
  splitJws,
  type VectorContext,
} from "./vectors.context.ts";
import {
  challengeOf,
  ENCODINGS,
  forgeWithR,
  holdsWithoutCofactor,
  scalarOf,
  universalSignature,
  withScalar,
} from "./vectors.ed25519.ts";
import {
  type BundleInput,
  EMPTY_STATE,
  LICENSE_TYP,
  OTHER_PRODUCT,
  replaceOnce,
  type Vector,
} from "./vectors.model.ts";
import { concatBytes, prefixedMessage, signPrefixed } from "./vectors.signer.ts";

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function prependClaim(payload: string, claim: string): string {
  return `{${claim},${payload.slice(1)}`;
}

function nestedArrays(depth: number): string {
  return `${"[".repeat(depth)}${"]".repeat(depth)}`;
}

async function stateVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, license, certificate, entitled, graceUntil, validBundle, input } = context;
  const shortCertificate = { exp: NOW + 30 * DAY, grace: 2 * DAY };
  const shortCertificateBundle = await context.withCertificate(shortCertificate);
  const certificateGraceUntil = shortCertificate.exp + shortCertificate.grace;
  const revokedBundle = licenseBundle(
    context.signedCertificate,
    context.signedLicense,
    await signRevocation(context.revocation(context.rootLive), context.rootLive.privateKey),
  );
  const rootDev = keys["root-dev"];
  const devBundle = licenseBundle(
    await context.signCertificateWith({ iss: rootDev.kid, mod: "dev" }, rootDev),
    await context.signLicenseWith({ mod: "dev" }),
  );
  const fresh = await context.signCertificateWith({ iat: NOW, nbf: NOW - DAY });
  const recentReqs = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((index) => sha256Base64url(`request-${index}`)));
  const oldestRecent = recentReqs[0] ?? "";
  const anyFeatures = ["audit", "billing.extended", "sso"];
  const meta4096 = { blob: "a".repeat(4085) };
  if (JSON.stringify(meta4096).length !== 4096) {
    throw new Error("vectors: meta of 4096 bytes");
  }
  const maxLimits = { ...license.limits, storage: Number.MAX_SAFE_INTEGER };

  return [
    bundleVector(
      "valid/basic",
      "Certificate signed by the configured root and a license inside every ceiling",
      input(validBundle),
      {
        result: "valid",
        ...entitled,
      },
    ),
    bundleVector(
      "valid/no-limits",
      "Certificate and license with empty limits",
      input(
        licenseBundle(await context.signCertificateWith({ limits: {} }), await context.signLicenseWith({ limits: {} })),
      ),
      { result: "valid", ...entitled, limits: {} },
    ),
    bundleVector(
      "valid/certificate-any-feature",
      'Certificate with features ["*"] allows any license feature',
      input(
        licenseBundle(
          await context.signCertificateWith({ features: ["*"] }),
          await context.signLicenseWith({ features: anyFeatures }),
        ),
      ),
      { result: "valid", ...entitled, features: anyFeatures },
    ),
    bundleVector(
      "valid/meta-and-msv",
      "License with meta and msv",
      input(await context.withLicense({ meta: { regions: ["eu", "us"] }, msv: 2 })),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/meta-4096-bytes",
      "License meta of exactly 4096 bytes as it appears in the payload",
      input(await context.withLicense({ meta: meta4096, msv: 1 })),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/limit-max-safe-integer",
      "License limit of 2^53 - 1 on a key the certificate does not bound",
      input(await context.withLicense({ limits: maxLimits })),
      { result: "valid", ...entitled, limits: maxLimits },
    ),
    bundleVector(
      "valid/unknown-claim",
      "License with a claim the format does not define is accepted",
      input(await context.withRawLicense(context.licensePayload({ x_vendor_note: "kept" }))),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/unknown-term",
      "License term with an unknown kind is treated as fixed",
      input(await context.withRawLicense(context.licensePayload({ term: { kind: "lease" } }))),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/invalid-interval",
      "Subscription term with an interval outside the grammar is treated as fixed",
      input(await context.withRawLicense(context.licensePayload({ term: { kind: "subscription", interval: "P1W" } }))),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/second-root",
      "Certificate signed by the second root of the configured list",
      input(validBundle, { roots: [keys["root-live-unknown"].encoded, context.rootLive.encoded] }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/dev-root",
      "Dev chain accepted with devRoot in the build that accepts it",
      input(devBundle, { devRoot: rootDev.encoded }),
      { result: "valid", ...entitled },
      { build: "dev-root" },
    ),
    bundleVector(
      "valid/dev-root-ignored",
      "devRoot in the default build is ignored with a warning and the live chain verifies with the roots",
      input(validBundle, { devRoot: rootDev.encoded }),
      { result: "valid", ...entitled, warnings: ["dev_root_ignored"] },
    ),
    bundleVector(
      "valid/now-at-nbf-tolerance",
      "now exactly at nbf - 300 of the license",
      input(await context.withLicense({ nbf: NOW + 300 })),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/iat-in-future",
      "License iat one hour ahead of now is accepted with the clock_skew warning",
      input(await context.withLicense({ iat: NOW + 3600, nbf: NOW })),
      { result: "valid", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "valid/offline-response",
      "Offline response with nbf = iat - 86400 on a clock 20 hours behind",
      input(await context.withLicense({ nbf: NOW - DAY }), { now: NOW - 20 * 3600 }),
      { result: "valid", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "valid/offline-certificate-clock-behind",
      "Fresh certificate with nbf = iat - 86400 and an offline response on a clock 12 hours behind",
      input(licenseBundle(fresh, await context.signLicenseWith({ nbf: NOW - DAY })), { now: NOW - 12 * 3600 }),
      { result: "valid", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "valid/clock-rollback-stored-at-tolerance",
      "Stored maxIat exactly one day plus 300 seconds ahead of now is not a rollback",
      input(validBundle, { state: { ...EMPTY_STATE, maxIat: NOW + DAY + 300 } }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/clock-rollback-evaluated-at-tolerance",
      "License iat exactly one day plus 300 seconds ahead of now is not a rollback",
      input(await context.withLicense({ iat: NOW + DAY + 300, nbf: NOW })),
      { result: "valid", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "expired/clock-rollback-evaluated-past-tolerance",
      "License iat one second past one day plus 300 seconds ahead of now",
      input(await context.withLicense({ iat: NOW + DAY + 301, nbf: NOW })),
      { result: "expired", reason: "clock_rollback", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "valid/clock-rollback-within-one-day",
      "Stored maxIat exactly one day ahead of now is not a rollback",
      input(validBundle, { state: { ...EMPTY_STATE, maxIat: NOW + DAY } }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/clock-small-rollback",
      "Clock one hour behind the stored clock mark is inside the tolerance and keeps the mark",
      input(validBundle, { installed: true, state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + 3600 } }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/clock-mark-at-tolerance",
      "Stored clock mark exactly one day plus 300 seconds ahead of now is not a rollback",
      input(validBundle, { installed: true, state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + DAY + 300 } }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/state-without-clock-mark",
      "Stored state written before the clock mark existed loads and the mark starts at now",
      input(validBundle, {
        installed: true,
        state: {
          maxIat: NOW,
          revocations: {},
          maxIatBySub: { [license.sub]: NOW },
          maxPubByChannelName: {},
          recentReqs: [],
        },
      }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/installed-before-nbf",
      "Document already accepted and stored, reread with the clock ten minutes before nbf - 300",
      input(await context.withLicense({ nbf: NOW + 900 }), { installed: true }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/request-among-recent",
      "File response whose req is one of the last 8 generated requests",
      input(await context.withLicense({ req: oldestRecent }), {
        fromFile: true,
        state: { ...EMPTY_STATE, recentReqs },
      }),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/clock-forward-bound-request",
      "Clock mark seven days ahead and a network document bound to a recent request: valid, the mark drops to iat and the request is consumed",
      input(await context.withLicense({ req: oldestRecent }), {
        state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + 7 * DAY, recentReqs },
      }),
      {
        result: "valid",
        ...entitled,
        state: {
          ...EMPTY_STATE,
          maxIat: NOW,
          maxSeenNow: NOW,
          maxIatBySub: { [license.sub]: NOW },
          recentReqs: recentReqs.slice(1),
        },
      },
    ),
    bundleVector(
      "expired/clock-forward-request-consumed",
      "Clock mark seven days ahead and the same bound document again after its request was consumed: the mark stays",
      input(await context.withLicense({ req: oldestRecent }), {
        state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + 7 * DAY, recentReqs: recentReqs.slice(1) },
      }),
      {
        result: "expired",
        reason: "clock_rollback",
        ...entitled,
        state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + 7 * DAY, recentReqs: recentReqs.slice(1) },
      },
    ),
    bundleVector(
      "expired/clock-forward-year-mark-at-grace-until",
      "Clock one year ahead with the document past its grace: the mark rises only up to graceUntil",
      input(validBundle, { now: NOW + 365 * DAY }),
      {
        result: "expired",
        reason: "document_expired",
        ...entitled,
        state: { ...EMPTY_STATE, maxSeenNow: graceUntil },
      },
    ),
    bundleVector(
      "valid/meta-numbers",
      "License meta with a fraction, a negative, an exponent and an integer above 2^53",
      input(
        await context.withRawLicense(
          context
            .licensePayload({ meta: "__META__", msv: 1 })
            .replace('"__META__"', '{"ratio":1.5,"offset":-2,"scale":2e3,"big":9007199254740993}'),
        ),
      ),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "valid/json-depth-64",
      "Payload nested exactly 64 levels deep counting the root object",
      input(await context.withRawLicense(prependClaim(context.licensePayload(), `"x_deep":${nestedArrays(63)}`))),
      { result: "valid", ...entitled },
    ),
    bundleVector(
      "grace/document-in-grace",
      "License past exp and before exp + grace",
      input(validBundle, { now: license.exp + DAY }),
      {
        result: "grace",
        ...entitled,
      },
    ),
    bundleVector("grace/now-at-exp", "now exactly at exp of the license", input(validBundle, { now: license.exp }), {
      result: "grace",
      ...entitled,
    }),
    bundleVector(
      "grace/certificate-in-grace",
      "Certificate past exp inside its grace, document inside its own grace",
      input(
        licenseBundle(
          await context.signCertificateWith({ exp: NOW + 20 * DAY }),
          await context.signLicenseWith({ exp: NOW + 20 * DAY }),
        ),
        { now: NOW + 21 * DAY },
      ),
      { result: "grace", ...entitled, graceUntil: NOW + 34 * DAY },
    ),
    bundleVector(
      "grace/grace-until-by-certificate",
      "graceUntil is the certificate exp + grace when it is lower than the document one",
      input(shortCertificateBundle, { now: NOW + 31 * DAY }),
      { result: "grace", ...entitled, graceUntil: certificateGraceUntil },
    ),
    bundleVector(
      "grace/one-second-before-issuer-grace-until",
      "One second before cert.exp + cert.grace",
      input(shortCertificateBundle, { now: certificateGraceUntil - 1 }),
      { result: "grace", ...entitled, graceUntil: certificateGraceUntil },
    ),
    bundleVector(
      "expired/document-outside-grace",
      "One day after exp + grace",
      input(validBundle, { now: graceUntil + DAY }),
      { result: "expired", reason: "document_expired", ...entitled },
    ),
    bundleVector(
      "expired/document-at-grace-until",
      "now exactly at graceUntil is expired with document_expired",
      input(validBundle, { now: graceUntil }),
      { result: "expired", reason: "document_expired", ...entitled },
    ),
    bundleVector(
      "expired/issuer-outside-grace",
      "Certificate past exp + grace",
      input(shortCertificateBundle, { now: certificateGraceUntil + DAY }),
      { result: "expired", reason: "issuer_expired", ...entitled, graceUntil: certificateGraceUntil },
    ),
    bundleVector(
      "expired/issuer-at-grace-until",
      "now exactly at cert.exp + cert.grace is expired with issuer_expired",
      input(shortCertificateBundle, { now: certificateGraceUntil }),
      { result: "expired", reason: "issuer_expired", ...entitled, graceUntil: certificateGraceUntil },
    ),
    bundleVector(
      "expired/issuer-revoked",
      "Issuer in the root revocation list carried by the bundle: no entitlements",
      input(revokedBundle),
      { result: "expired", reason: "issuer_revoked", features: [], limits: {}, graceUntil, warnings: [] },
    ),
    bundleVector(
      "expired/clock-rollback",
      "Stored maxIat two days ahead of now",
      input(validBundle, { state: { ...EMPTY_STATE, maxIat: NOW + 2 * DAY } }),
      { result: "expired", reason: "clock_rollback", ...entitled },
    ),
    bundleVector(
      "expired/clock-rollback-past-tolerance",
      "Stored maxIat one second past one day plus the 300 second tolerance",
      input(validBundle, { state: { ...EMPTY_STATE, maxIat: NOW + DAY + 301 } }),
      { result: "expired", reason: "clock_rollback", ...entitled },
    ),
    bundleVector(
      "expired/clock-mark-past-tolerance",
      "Stored clock mark one second past one day plus the 300 second tolerance",
      input(validBundle, { installed: true, state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + DAY + 301 } }),
      { result: "expired", reason: "clock_rollback", ...entitled },
    ),
    bundleVector(
      "expired/clock-held-back",
      "Clock held back two days below the time seen at an earlier read, near the signed iat",
      input(validBundle, { installed: true, state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW + 2 * DAY } }),
      { result: "expired", reason: "clock_rollback", ...entitled },
    ),
    bundleVector(
      "expired/frozen-clock-after-expiry",
      "Clock frozen before exp after an earlier read saw the document past its grace",
      input(validBundle, { installed: true, state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: graceUntil + DAY } }),
      { result: "expired", reason: "clock_rollback", ...entitled },
    ),
    bundleVector(
      "expired/future-iat-stretch",
      "License iat two days in the future counts for maxIat before being stored",
      input(await context.withLicense({ iat: NOW + 2 * DAY, nbf: NOW })),
      { result: "expired", reason: "clock_rollback", ...entitled, warnings: ["clock_skew"] },
    ),
    bundleVector(
      "expired/revoked-over-rollback",
      "issuer_revoked takes precedence over clock_rollback",
      input(revokedBundle, { state: { ...EMPTY_STATE, maxIat: NOW + 2 * DAY } }),
      { result: "expired", reason: "issuer_revoked", features: [], limits: {}, graceUntil, warnings: [] },
    ),
    bundleVector(
      "expired/rollback-over-issuer-expired",
      "clock_rollback takes precedence over issuer_expired",
      input(shortCertificateBundle, {
        now: certificateGraceUntil + DAY,
        state: { ...EMPTY_STATE, maxIat: certificateGraceUntil + 3 * DAY },
      }),
      { result: "expired", reason: "clock_rollback", ...entitled, graceUntil: certificateGraceUntil },
    ),
    bundleVector(
      "errors/request-not-recent",
      "File response whose req is not among the last 8 generated requests",
      input(await context.withLicense({ req: await sha256Base64url("request-9") }), {
        fromFile: true,
        state: { ...EMPTY_STATE, recentReqs },
      }),
      { result: "error", code: "instance_mismatch", cause: "request_mismatch" },
    ),
    bundleVector(
      "errors/stale-document",
      "Stored iat for the same sub is newer than the bundle",
      input(validBundle, { state: { ...EMPTY_STATE, maxIat: NOW + 60, maxIatBySub: { [license.sub]: NOW + 60 } } }),
      { result: "error", code: "stale_document" },
    ),
    bundleVector(
      "errors/dev-document-too-long",
      "Dev license that lives more than 30 days",
      input(
        licenseBundle(
          await context.signCertificateWith({ iss: rootDev.kid, mod: "dev" }, rootDev),
          await context.signLicenseWith({ mod: "dev", exp: NOW + 31 * DAY }),
        ),
        { devRoot: rootDev.encoded },
      ),
      { result: "error", code: "issuer_ceiling_exceeded" },
      { build: "dev-root" },
    ),
    bundleVector(
      "errors/dev-root-repeats-root",
      "devRoot with the same key as a configured root",
      input(validBundle, { devRoot: context.rootLive.encoded.replace("mk_pub_live_", "mk_pub_dev_") }),
      { result: "error", code: "invalid_config" },
      { build: "dev-root" },
    ),
    bundleVector(
      "errors/dev-document-without-dev-root",
      "Dev chain without devRoot is unknown_root, never mode_mismatch",
      input(devBundle),
      { result: "error", code: "unknown_root" },
    ),
    bundleVector(
      "errors/certificate-nbf-future",
      "Certificate nbf 301 seconds ahead of now",
      input(await context.withCertificate({ nbf: NOW + 301 })),
      { result: "error", code: "not_yet_valid" },
    ),
    bundleVector(
      "errors/leaf-nbf-past-tolerance",
      "License nbf 301 seconds ahead of now",
      input(await context.withLicense({ nbf: NOW + 301 })),
      { result: "error", code: "not_yet_valid" },
    ),
    bundleVector(
      "errors/lifetime-over-mdl",
      "License lifetime longer than the certificate mdl",
      input(await context.withCertificate({ mdl: 20 * DAY })),
      { result: "error", code: "issuer_ceiling_exceeded" },
    ),
    bundleVector(
      "errors/exp-after-certificate-exp",
      "License exp one second after the certificate exp",
      input(await context.withLicense({ exp: certificate.exp + 1, cte: undefined })),
      { result: "error", code: "issuer_ceiling_exceeded" },
    ),
  ];
}

async function errorVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, license, signedCertificate, signedLicense, validBundle, input } = context;
  const error = (id: string, description: string, bundle: string, code: string, overrides = {}) =>
    errorVector(id, description, input(bundle, overrides), code);
  const raw = (overrides: Record<string, unknown>, header: Record<string, unknown> = {}) =>
    context.withRawLicense(context.licensePayload(overrides), header);
  const rawText = (payload: string) => context.withRawLicense(payload);
  const payload = context.licensePayload();
  const testRoot = keys["root-test"];
  const unknownRoot = keys["root-live-unknown"];
  const revocationList = await signRevocation(
    context.revocation(context.rootLive, { revoked: [] }),
    context.rootLive.privateKey,
  );
  const { header, signature } = splitJws(signedLicense);
  const certificateOtherIss = await signJwsText(
    headerOf("issuer+jwt", context.rootLive.kid),
    JSON.stringify({ ...context.certificate, iss: unknownRoot.kid }),
    context.rootLive.privateKey,
  );
  const otherIssuerLicense = await signJwsText(
    headerOf(LICENSE_TYP, OTHER_ISSUER_SUB),
    context.licensePayload({ iss: OTHER_ISSUER_SUB }),
    keys.issuer.privateKey,
  );
  const eddsaSigningInput = `${encodeBase64url(utf8(JSON.stringify({ alg: "EdDSA", typ: LICENSE_TYP, kid: ISSUER_SUB })))}.${encodeBase64url(utf8(payload))}`;
  const eddsaLicense = `${eddsaSigningInput}.${encodeBase64url(signNode(null, utf8(eddsaSigningInput), keys.issuer.signer.ed25519Key))}`;
  const features257 = Array.from({ length: 257 }, (_, index) => `f${index}`);

  return [
    error(
      "errors/unknown-root",
      "Certificate signed by a root that is not configured",
      await context.withCertificate({ iss: unknownRoot.kid }, unknownRoot),
      "unknown_root",
    ),
    error("errors/wrong-audience", "Verifier configured for another product", validBundle, "wrong_audience", {
      product: OTHER_PRODUCT,
    }),
    error(
      "errors/leaf-audience-other",
      "License aud different from the certificate aud",
      await context.withLicense({ aud: OTHER_PRODUCT }),
      "wrong_audience",
    ),
    error(
      "errors/test-document-live-roots",
      "Test chain checked against live roots",
      licenseBundle(
        await signCertificate({ ...context.certificate, iss: testRoot.kid, mod: "test" }, testRoot.privateKey),
        await signLicense({ ...license, mod: "test" }, keys.issuer.privateKey),
      ),
      "mode_mismatch",
    ),
    error(
      "errors/leaf-mode-other",
      "License mod test under a live certificate",
      await context.withLicense({ mod: "test" }),
      "mode_mismatch",
    ),
    error(
      "errors/installed-without-instance",
      "Stored license reread with installed but no configured instance",
      validBundle,
      "invalid_config",
      { installed: true, instance: undefined },
    ),
    error(
      "errors/from-file-without-instance",
      "License installed from a file with no configured instance",
      validBundle,
      "invalid_config",
      { fromFile: true, instance: undefined },
    ),
    error("errors/mixed-mode-roots", "Configured roots mix live and test", validBundle, "invalid_config", {
      roots: [context.rootLive.encoded, testRoot.encoded],
    }),
    error(
      "errors/leaf-typ-unknown",
      "leafTyp that is neither license+jwt nor artifact-manifest+jwt",
      validBundle,
      "invalid_config",
      { leafTyp: "brand+jwt" as BundleInput["leafTyp"] },
    ),
    error("errors/empty-roots", "Configured roots are empty", validBundle, "invalid_config", { roots: [] }),
    error("errors/nine-roots", "Nine distinct configured roots", validBundle, "invalid_config", {
      roots: (
        [
          "root-live",
          "root-live-second",
          "root-live-unknown",
          "root-live-4",
          "root-live-5",
          "root-live-6",
          "root-live-7",
          "root-live-8",
          "root-live-9",
        ] as const
      ).map((name) => keys[name].encoded),
    }),
    error("errors/dev-key-in-roots", "A mk_pub_dev_ key in roots instead of devRoot", validBundle, "invalid_config", {
      roots: [keys["root-dev"].encoded],
    }),
    error(
      "errors/certificate-signature-altered",
      "First byte of the certificate signature flipped",
      rawBundle(alterSignature(signedCertificate), signedLicense),
      "bad_signature",
    ),
    error(
      "errors/leaf-signature-altered",
      "First byte of the license signature flipped",
      rawBundle(signedCertificate, alterSignature(signedLicense)),
      "bad_signature",
    ),
    error("errors/crit", "License header with crit", await raw({}, { crit: ["exp"] }), "crit_present"),
    error(
      "errors/alg-eddsa",
      "License signed with Ed25519 alone under alg EdDSA, the scheme before composite signatures",
      rawBundle(signedCertificate, eddsaLicense),
      "unsupported_alg",
    ),
    error("errors/alg-none", "License header with alg none", await raw({}, { alg: "none" }), "unsupported_alg"),
    error("errors/alg-hs256", "License header with alg HS256", await raw({}, { alg: "HS256" }), "unsupported_alg"),
    error(
      "errors/typ-swapped",
      "License in the leaf position with typ issuer+jwt",
      await raw({}, { typ: "issuer+jwt" }),
      "typ_mismatch",
    ),
    error(
      "errors/typ-parts-swapped",
      "License first and certificate second",
      rawBundle(signedLicense, signedCertificate),
      "typ_mismatch",
    ),
    error(
      "errors/typ-application-prefix",
      "License typ application/license+jwt",
      await raw({}, { typ: "application/license+jwt" }),
      "typ_mismatch",
    ),
    error("errors/typ-uppercase", "License typ License+JWT", await raw({}, { typ: "License+JWT" }), "typ_mismatch"),
    error(
      "errors/header-jwk",
      "License header with a jwk member",
      await raw({}, { jwk: context.certificate.cnf.jwk }),
      "malformed",
    ),
    error("errors/header-x5c", "License header with an x5c member", await raw({}, { x5c: ["MIIB"] }), "malformed"),
    error("errors/header-b64", "License header with a b64 member", await raw({}, { b64: false }), "malformed"),
    error(
      "errors/header-duplicate-member",
      "License header with kid twice",
      rawBundle(
        signedCertificate,
        await signJwsText(
          `{"alg":"${COMPOSITE_ALGORITHM}","typ":"license+jwt","kid":"${ISSUER_SUB}","kid":"${ISSUER_SUB}"}`,
          payload,
          keys.issuer.privateKey,
        ),
      ),
      "malformed",
    ),
    error(
      "errors/kid-not-iss",
      "License header kid different from iss",
      await raw({}, { kid: OTHER_ISSUER_SUB }),
      "malformed",
    ),
    error(
      "errors/certificate-kid-not-iss",
      "Certificate iss different from its header kid",
      rawBundle(certificateOtherIss, signedLicense),
      "malformed",
    ),
    error(
      "errors/leaf-iss-not-certificate-sub",
      "License iss different from the certificate sub",
      rawBundle(signedCertificate, otherIssuerLicense),
      "malformed",
    ),
    error(
      "errors/duplicate-claim",
      "License payload with sub twice",
      await rawText(`{"sub":"lic_duplicate",${payload.slice(1)}`),
      "malformed",
    ),
    error(
      "errors/duplicate-escaped-key",
      "License payload with sub and its escaped form",
      await rawText(`{"\\u0073ub":"lic_duplicate",${payload.slice(1)}`),
      "malformed",
    ),
    error(
      "errors/base64-padding",
      "License signature with base64 padding",
      rawBundle(signedCertificate, `${signedLicense}==`),
      "malformed",
    ),
    error(
      "errors/base64-non-canonical-bits",
      "License signature whose last character leaves non-zero bits",
      rawBundle(
        signedCertificate,
        `${signedLicense.slice(0, -1)}${BASE64URL_ALPHABET.charAt(BASE64URL_ALPHABET.indexOf(signedLicense.slice(-1)) + 1)}`,
      ),
      "malformed",
    ),
    error(
      "errors/integer-fraction",
      "License grace written as 1209600.0",
      await rawText(replaceOnce(payload, '"grace":1209600', '"grace":1209600.0')),
      "malformed",
    ),
    error(
      "errors/integer-exponent",
      "License grace written as 1.2096e6",
      await rawText(replaceOnce(payload, '"grace":1209600', '"grace":1.2096e6')),
      "malformed",
    ),
    error(
      "errors/integer-above-2-53",
      "License grace of 2^53 + 1",
      await rawText(replaceOnce(payload, '"grace":1209600', '"grace":9007199254740993')),
      "malformed",
    ),
    error(
      "errors/integer-negative-zero",
      "License grace written as -0",
      await rawText(replaceOnce(payload, '"grace":1209600', '"grace":-0')),
      "malformed",
    ),
    error(
      "errors/utf8-invalid",
      "License payload with the byte 0xFF inside a string",
      rawBundle(
        signedCertificate,
        await signJwsBytes(
          headerOf(LICENSE_TYP, ISSUER_SUB),
          new Uint8Array([...Buffer.from(`{"x_note":"`), 0xff, ...Buffer.from(`",${payload.slice(1)}`)]),
          keys.issuer.privateKey,
        ),
      ),
      "malformed",
    ),
    error(
      "errors/utf8-bom",
      "License payload starting with a UTF-8 BOM",
      rawBundle(
        signedCertificate,
        await signJwsBytes(
          headerOf(LICENSE_TYP, ISSUER_SUB),
          new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(payload)]),
          keys.issuer.privateKey,
        ),
      ),
      "malformed",
    ),
    error(
      "errors/lone-surrogate",
      "License payload with a lone surrogate escape",
      await rawText(prependClaim(payload, '"x_note":"\\ud800"')),
      "malformed",
    ),
    error(
      "errors/json-depth-65",
      "Payload nested 65 levels deep counting the root object",
      await rawText(prependClaim(payload, `"x_deep":${nestedArrays(64)}`)),
      "malformed",
    ),
    error("errors/aud-array", "License aud as an array", await raw({ aud: [context.license.aud] }), "malformed"),
    error("errors/cnf-missing", "License without cnf", await raw({ cnf: undefined }), "malformed"),
    error("errors/cnf-jkt-missing", "License with cnf and without cnf.jkt", await raw({ cnf: {} }), "malformed"),
    error("errors/msv-without-meta", "License with msv and without meta", await raw({ msv: 1 }), "malformed"),
    error(
      "errors/features-repeated",
      "License features with a repeated entry",
      await raw({ features: ["audit", "audit"] }),
      "malformed",
    ),
    error("errors/features-257", "License with 257 features", await raw({ features: features257 }), "too_large"),
    error("errors/feature-star-in-leaf", 'License features ["*"]', await raw({ features: ["*"] }), "malformed"),
    error(
      "errors/feature-outside-ceiling",
      "License feature that the certificate does not allow",
      await context.withLicense({ features: ["audit", "billing", "sso"] }),
      "issuer_ceiling_exceeded",
    ),
    error(
      "errors/limit-missing-under-ceiling",
      "License without a limit the certificate bounds",
      await context.withLicense({ limits: { seats: 25 } }),
      "issuer_ceiling_exceeded",
    ),
    error(
      "errors/limit-above-ceiling",
      "License limit above the certificate ceiling",
      await context.withLicense({ limits: { seats: 2001, servers: 3 } }),
      "issuer_ceiling_exceeded",
    ),
    error(
      "errors/exp-after-cte",
      "License exp one second after cte",
      await context.withLicense({ cte: license.exp - 1 }),
      "issuer_ceiling_exceeded",
    ),
    error(
      "errors/capability-missing",
      "Certificate without license.issue",
      await context.withCertificate({ cap: ["brand.sign"] }),
      "issuer_capability_missing",
    ),
    error("errors/instance-other", "License bound to another instance", validBundle, "instance_mismatch", {
      instance: keys["instance-other"].kid,
    }),
    error(
      "errors/leaf-nbf-future",
      "License nbf one day ahead of now",
      await context.withLicense({ nbf: NOW + DAY }),
      "not_yet_valid",
    ),
    error(
      "errors/src-http-remote",
      "License src over http to a host that is not local",
      await raw({ src: "http://licenses.example.com" }),
      "invalid_src",
    ),
    error(
      "errors/src-credentials",
      "License src with credentials",
      await raw({ src: "https://user:secret@licenses.example.com" }),
      "invalid_src",
    ),
    error(
      "errors/src-trailing-slash",
      "License src with a trailing slash",
      await raw({ src: "https://licenses.example.com/" }),
      "invalid_src",
    ),
    error(
      "errors/src-port-leading-zero",
      "License src with port 08080",
      await raw({ src: "https://licenses.example.com:08080" }),
      "invalid_src",
    ),
    error(
      "errors/meta-5-kib",
      "License meta of 5 KiB",
      await raw({ meta: { blob: "a".repeat(5 * 1024) }, msv: 1 }),
      "too_large",
    ),
    error(
      "errors/meta-depth-3",
      "License meta nested three levels",
      await raw({ meta: { a: { b: { c: 1 } } }, msv: 1 }),
      "too_large",
    ),
    error(
      "errors/jws-over-96-kib",
      "License JWS longer than 96 KiB",
      await raw({ x_padding: "a".repeat(75_000) }),
      "too_large",
    ),
    error(
      "errors/bundle-over-limit",
      `Bundle longer than ${FORMAT_LIMITS.bundleBytes} bytes`,
      `mkb1~${"A".repeat(FORMAT_LIMITS.bundleBytes)}`,
      "too_large",
    ),
    error("errors/prefix-mkb9", "Bundle with an unknown prefix", `mkb9${validBundle.slice(4)}`, "unsupported_version"),
    error("errors/prefix-uppercase", "Bundle prefix MKB1", `MKB1${validBundle.slice(4)}`, "unsupported_version"),
    error("errors/bundle-trailing-tilde", "Bundle ending in ~", `${validBundle}~`, "malformed"),
    error(
      "errors/bundle-empty-part",
      "Bundle with an empty part",
      rawBundle(signedCertificate, "", signedLicense),
      "malformed",
    ),
    error(
      "errors/bundle-four-parts",
      "Bundle with four parts",
      rawBundle(signedCertificate, signedLicense, revocationList, revocationList),
      "malformed",
    ),
    error(
      "errors/bundle-two-certificates",
      "Bundle with the certificate in the leaf position",
      rawBundle(signedCertificate, signedCertificate),
      "typ_mismatch",
    ),
    error(
      "errors/third-part-other-typ",
      "Bundle whose third part is a license",
      rawBundle(signedCertificate, signedLicense, signedLicense),
      "typ_mismatch",
    ),
    error(
      "errors/signature-3372-bytes",
      "License signature that decodes to 3372 bytes",
      rawBundle(
        signedCertificate,
        `${signedLicense.slice(0, signedLicense.lastIndexOf("."))}.${encodeBase64url(signature.slice(0, -1))}`,
      ),
      "malformed",
    ),
    error(
      "errors/signature-3374-bytes",
      "License signature that decodes to 3374 bytes",
      rawBundle(
        signedCertificate,
        `${signedLicense.slice(0, signedLicense.lastIndexOf("."))}.${encodeBase64url(concatBytes(signature, new Uint8Array(1)))}`,
      ),
      "malformed",
    ),
    error(
      "errors/src-instance-path",
      "License src whose base path contains /v1/instance/",
      await raw({ src: "https://licenses.example.com/v1/instance/x" }),
      "invalid_src",
    ),
    error(
      "errors/leaf-iat-after-exp",
      "License iat one second after its exp",
      await raw({ iat: license.exp + 1 }),
      "malformed",
    ),
    error(
      "errors/certificate-iat-after-exp",
      "Certificate iat one second after its exp",
      rawBundle(
        await signJwsText(
          headerOf("issuer+jwt", context.rootLive.kid),
          JSON.stringify({ ...context.certificate, iat: context.certificate.exp + 1 }),
          context.rootLive.privateKey,
        ),
        signedLicense,
      ),
      "malformed",
    ),
    error("errors/id-129-bytes", "License sub of 129 bytes", await raw({ sub: `lic_${"x".repeat(125)}` }), "too_large"),
    error("errors/config-now-negative", "now is negative", validBundle, "invalid_config", { now: -1 }),
    error("errors/config-state-max-iat-text", "state.maxIat is a string", validBundle, "invalid_config", {
      state: { ...EMPTY_STATE, maxIat: "0" as unknown as number },
    }),
    error("errors/config-state-clock-mark-negative", "state.maxSeenNow is negative", validBundle, "invalid_config", {
      state: { ...EMPTY_STATE, maxSeenNow: -1 },
    }),
    error("errors/config-instance-not-thumbprint", "instance is not a thumbprint", validBundle, "invalid_config", {
      instance: "not-a-thumbprint",
    }),
    error(
      "errors/config-revoked-issuers-not-ids",
      "revokedIssuers holds a value that is not an issuer id",
      validBundle,
      "invalid_config",
      { revokedIssuers: ["not an issuer"] },
    ),
    error("errors/config-installed-not-boolean", "installed is not a boolean", validBundle, "invalid_config", {
      installed: "yes" as unknown as boolean,
    }),
    error("errors/config-from-file-not-boolean", "fromFile is not a boolean", validBundle, "invalid_config", {
      fromFile: 1 as unknown as boolean,
    }),
    error(
      "errors/payload-byte-altered",
      "License payload changed after signing",
      rawBundle(
        signedCertificate,
        `${header}.${encodeBase64url(Buffer.from(context.licensePayload({ plan: "plan_01JB7P9Z3E" })))}.${encodeBase64url(signature)}`,
      ),
      "bad_signature",
    ),
  ];
}

async function fabricatedVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, signedCertificate, signedLicense, input } = context;
  const { header, payload } = splitJws(signedLicense);
  const issuer = keys.issuer.signer;
  const messageOf = (encodedPayload: string) => prefixedMessage("jws:v1", utf8(`${header}.${encodedPayload}`));
  const valid = signPrefixed(issuer, messageOf(payload));
  const forged = (r: Uint8Array) =>
    forgeWithR({ seed: issuer.ed25519Seed, publicKey: issuer.ed25519PublicKey, r, message: messageOf(payload) });
  const smallOrderLeaf = async (encodedKey: Uint8Array) => {
    for (let attempt = 0; ; attempt++) {
      const encodedPayload = encodeBase64url(utf8(context.licensePayload({ x_attempt: attempt })));
      const challenge = await challengeOf(ENCODINGS.identity, encodedKey, messageOf(encodedPayload));
      if (challenge % 2n === 0n) {
        return encodedPayload;
      }
    }
  };
  const fabricated = async (vector: {
    id: string;
    description: string;
    ed25519PublicKey: Uint8Array;
    leafPayload?: string;
    ed25519Signature: Uint8Array;
    certificate?: string;
    recipe: string;
    precheckOnly: boolean;
  }): Promise<Vector> => {
    const leafPayload = vector.leafPayload ?? payload;
    const message = messageOf(leafPayload);
    const holds = await holdsWithoutCofactor(vector.ed25519PublicKey, vector.ed25519Signature, message);
    if (holds !== vector.precheckOnly) {
      throw new Error(`vectors: ${vector.id} cofactorless equation`);
    }
    const signature = concatBytes(signPrefixed(issuer, message).mldsa, vector.ed25519Signature);
    const leaf = `${header}.${leafPayload}.${encodeBase64url(signature)}`;
    return bundleVector(
      vector.id,
      vector.description,
      input(rawBundle(vector.certificate ?? signedCertificate, leaf)),
      { result: "error", code: "bad_signature" },
      { fabricated: true, recipe: `${vector.recipe}; the ML-DSA-65 part of the signature is valid` },
    );
  };
  const forgedR = async (id: string, description: string, r: Uint8Array, recipe: string, precheckOnly = true) =>
    fabricated({
      id,
      description,
      ed25519PublicKey: issuer.ed25519PublicKey,
      ed25519Signature: await forged(r),
      recipe,
      precheckOnly,
    });
  const smallOrderIssuer = async (id: string, description: string, encodedKey: Uint8Array, recipe: string) =>
    fabricated({
      id,
      description,
      ed25519PublicKey: encodedKey,
      leafPayload: await smallOrderLeaf(encodedKey),
      ed25519Signature: universalSignature(),
      certificate: await context.signCertificateWith({
        cnf: {
          jwk: {
            kty: "AKP",
            alg: COMPOSITE_ALGORITHM,
            pub: encodeBase64url(concatBytes(issuer.mldsaPublicKey, encodedKey)),
          },
        },
      }),
      recipe: `${recipe}; the ML-DSA-65 half of the issuer key is the real one; the license carries x_attempt, the first counter from 0 that makes k = SHA-512(R || A || M) mod L even over the prefixed message, so the cofactorless equation holds`,
      precheckOnly: true,
    });

  return [
    await fabricated({
      id: "errors/ed25519-s-plus-l",
      description:
        "License signature whose Ed25519 part has S replaced by S + L: the equation holds, only the S < L check rejects it",
      ed25519PublicKey: issuer.ed25519PublicKey,
      ed25519Signature: withScalar(valid.ed25519, scalarOf(valid.ed25519) + GROUP_ORDER),
      recipe:
        "Valid Ed25519 part with S replaced by S + L (little-endian); [S + L]B = [S]B, so the cofactorless equation holds",
      precheckOnly: true,
    }),
    await fabricated({
      id: "errors/ed25519-s-equals-l",
      description: "License signature whose Ed25519 part has S = L: fails the S < L check and also the equation",
      ed25519PublicKey: issuer.ed25519PublicKey,
      ed25519Signature: withScalar(valid.ed25519, GROUP_ORDER),
      recipe: "Valid Ed25519 part with S replaced by L; [L]B is the identity, so the equation fails too",
      precheckOnly: false,
    }),
    await forgedR(
      "errors/ed25519-r-small-order",
      "Ed25519 part with R at the canonical identity point and S = k * a",
      ENCODINGS.identity,
      "R = 0100..00 (identity), k = SHA-512(R || A || M) mod L over the prefixed message, S = k * a mod L with the issuer secret scalar; the cofactorless equation holds",
    ),
    await forgedR(
      "errors/ed25519-r-y-above-p",
      "Ed25519 part with R at the identity encoded with y = p + 1",
      ENCODINGS.identityAboveP,
      "R = little-endian p + 1 (non-canonical identity), S = k * a mod L with k over those R bytes; the cofactorless equation holds after reducing y",
    ),
    await forgedR(
      "errors/ed25519-r-identity-sign-bit",
      "Ed25519 part with R at the identity with the sign bit set (x = 0)",
      ENCODINGS.identitySignBit,
      "R = 0100..0080 (y = 1, sign bit 1), S = k * a mod L with k over those R bytes; the cofactorless equation holds ignoring the sign bit",
    ),
    await forgedR(
      "errors/ed25519-r-minus-one-sign-bit",
      "Ed25519 part with R at the order 2 point with the sign bit set (x = 0): the equation cannot hold without cofactor",
      ENCODINGS.minusOneSignBit,
      "R = little-endian p - 1 with bit 255 set (y = -1, sign bit 1), S = k * a mod L; only the cofactored equation holds, the cofactorless one cannot because R is outside the prime order subgroup",
      false,
    ),
    await smallOrderIssuer(
      "errors/ed25519-a-small-order-universal",
      "Certificate binds an issuer key whose Ed25519 half is the identity point and the license carries the universal Ed25519 signature",
      ENCODINGS.identity,
      "Ed25519 half of the issuer key x = 0100..00 (identity), Ed25519 part R = identity and S = 0, valid for any message without the small order check",
    ),
    await smallOrderIssuer(
      "errors/ed25519-a-y-above-p",
      "Ed25519 half of the issuer key is the identity encoded with y = p + 1 and the license carries the universal Ed25519 signature",
      ENCODINGS.identityAboveP,
      "Ed25519 half of the issuer key x = little-endian p + 1, Ed25519 part R = identity and S = 0",
    ),
    await smallOrderIssuer(
      "errors/ed25519-a-identity-sign-bit",
      "Ed25519 half of the issuer key is the identity with the sign bit set and the license carries the universal Ed25519 signature",
      ENCODINGS.identitySignBit,
      "Ed25519 half of the issuer key x = 0100..0080 (y = 1, sign bit 1), Ed25519 part R = identity and S = 0",
    ),
    await smallOrderIssuer(
      "errors/ed25519-a-minus-one-sign-bit",
      "Ed25519 half of the issuer key is the order 2 point with the sign bit set and the license carries the universal Ed25519 signature",
      ENCODINGS.minusOneSignBit,
      "Ed25519 half of the issuer key x = little-endian p - 1 with bit 255 set (y = -1, sign bit 1), Ed25519 part R = identity and S = 0",
    ),
    bundleVector(
      "errors/root-small-order",
      "Configured root whose Ed25519 half is the identity point",
      input(context.validBundle, {
        roots: [
          `mk_pub_live_${encodeBase64url(concatBytes(context.rootLive.signer.mldsaPublicKey, ENCODINGS.identity))}`,
        ],
      }),
      { result: "error", code: "invalid_config" },
      {
        fabricated: true,
        recipe:
          "Root key with the real ML-DSA-65 half and the Ed25519 half x = 0100..00 (identity point), rejected when the configuration is read",
      },
    ),
  ];
}

export async function bundleVectors(context: VectorContext): Promise<Vector[]> {
  return [...(await stateVectors(context)), ...(await errorVectors(context)), ...(await fabricatedVectors(context))];
}

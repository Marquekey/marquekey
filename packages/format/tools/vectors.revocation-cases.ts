import { FORMAT_LIMITS } from "../src/limits.ts";
import { signRevocation } from "../src/sign.ts";
import {
  alterSignature,
  bundleVector,
  DAY,
  headerOf,
  ISSUER_SUB,
  licenseBundle,
  NOW,
  OTHER_ISSUER_SUB,
  rawBundle,
  signJwsText,
  type VectorContext,
} from "./vectors.context.ts";
import { EMPTY_STATE, OTHER_PRODUCT, PRODUCT, type Vector } from "./vectors.model.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function revokedEntries(count: number): { kid: string; at: number }[] {
  const entries = Array.from({ length: count - 1 }, (_, index) => {
    const body = [...Array(6).keys()].map((position) =>
      CROCKFORD.charAt(Math.floor(index / 32 ** (5 - position)) % 32),
    );
    return { kid: `${index % 2 === 0 ? "iss" : "rsli"}_01JC0000000000000000${body.join("")}`, at: NOW - DAY };
  });
  return [...entries, { kid: ISSUER_SUB, at: NOW - DAY }];
}

export async function revocationVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, rootLive, entitled, graceUntil, input, signedCertificate, signedLicense, validBundle } = context;
  const second = keys["root-live-second"];
  const unknown = keys["root-live-unknown"];
  const rootDev = keys["root-dev"];
  const sign = (signer: typeof rootLive, overrides: Parameters<typeof context.revocation>[1] = {}) =>
    signRevocation(context.revocation(signer, overrides), signer.privateKey);
  const withList = (list: string) => licenseBundle(signedCertificate, signedLicense, list);
  const ignored = { result: "valid" as const, ...entitled, warnings: ["revocation_ignored"] };
  const revokedStatus = {
    result: "expired" as const,
    reason: "issuer_revoked",
    features: [],
    limits: {},
    graceUntil,
    warnings: [],
  };
  const list500 = await sign(rootLive, { revoked: revokedEntries(500) });
  if (list500.length > FORMAT_LIMITS.jwsBytes) {
    throw new Error("vectors: the 500 entry list must fit in one JWS");
  }
  const list501 = await signJwsText(
    headerOf("revocation+jwt", rootLive.kid),
    JSON.stringify(context.revocation(rootLive, { revoked: revokedEntries(501) })),
    rootLive.privateKey,
  );
  const secondList = await sign(second, { seq: 3 });
  const revokesIssuer = await sign(rootLive, { seq: 4 });
  const badEntryList = await signJwsText(
    headerOf("revocation+jwt", rootLive.kid),
    JSON.stringify(
      context.revocation(rootLive, {
        revoked: [
          { kid: ISSUER_SUB, at: NOW },
          { kid: "lic_01JB7R1N8C", at: NOW },
        ],
      }),
    ),
    rootLive.privateKey,
  );
  const liveOther = await sign(rootLive, { seq: 4, revoked: [{ kid: OTHER_ISSUER_SUB, at: NOW }] });
  const storedHigher = await sign(rootLive, { seq: 10, revoked: [{ kid: OTHER_ISSUER_SUB, at: NOW }] });
  const bundledLower = await sign(rootLive, { seq: 5 });
  const unknownList = await sign(unknown);
  const roots = [rootLive.encoded, second.encoded];
  const devCertificate = await context.signCertificateWith({ iss: rootDev.kid, mod: "dev" }, rootDev);
  const devLicense = await context.signLicenseWith({ mod: "dev" });
  const devList = await signRevocation({ ...context.revocation(rootDev), mod: "dev" }, rootDev.privateKey);
  const listInput = (token: string, overrides = {}) => ({
    token,
    roots: [rootLive.encoded],
    product: PRODUCT,
    mod: "live" as const,
    ...overrides,
  });

  return [
    bundleVector(
      "revocation/other-root-ignored",
      "List signed by a root that is not configured: ignored, the bundle is accepted",
      input(withList(unknownList)),
      ignored,
    ),
    bundleVector(
      "revocation/other-product-ignored",
      "List of another product: ignored, the bundle is accepted",
      input(withList(await sign(rootLive, { aud: OTHER_PRODUCT }))),
      ignored,
    ),
    bundleVector(
      "revocation/other-mode-ignored",
      "List with mod test signed by the live root: ignored, the bundle is accepted",
      input(withList(await sign(rootLive, { mod: "test" }))),
      ignored,
    ),
    bundleVector(
      "revocation/broken-third-part",
      "Third part that does not parse as a JWS: ignored, the bundle is accepted",
      input(rawBundle(signedCertificate, signedLicense, "a.b.c")),
      ignored,
    ),
    bundleVector(
      "revocation/stored-list-tampered",
      "Stored list of the configured root with an altered signature is dropped with revocation_ignored",
      input(validBundle, {
        state: { ...EMPTY_STATE, revocations: { [rootLive.kid]: { seq: 4, token: alterSignature(revokesIssuer) } } },
      }),
      ignored,
    ),
    bundleVector(
      "revocation/stored-under-other-root",
      "List of the second root stored under the kid of the first is dropped with revocation_ignored",
      input(validBundle, {
        roots,
        state: { ...EMPTY_STATE, revocations: { [rootLive.kid]: { seq: 3, token: secondList } } },
      }),
      ignored,
    ),
    bundleVector(
      "revocation/bad-entry-invalidates-list",
      "List whose second entry is not an issuer id is ignored as a whole, including the valid entry",
      input(withList(badEntryList)),
      ignored,
    ),
    bundleVector(
      "revocation/list-501-entries-ignored",
      "List with 501 entries that names the issuer: ignored, the bundle is accepted",
      input(withList(list501)),
      ignored,
    ),
    bundleVector(
      "revocation/list-500-entries",
      "List with 500 real issuer ids fits in 64 KiB and revokes the issuer",
      input(withList(list500)),
      revokedStatus,
    ),
    bundleVector(
      "revocation/static-revoked-issuers",
      "Issuer in the static revokedIssuers of the configuration",
      input(validBundle, { revokedIssuers: [ISSUER_SUB] }),
      revokedStatus,
    ),
    bundleVector(
      "revocation/union-of-two-roots",
      "Stored list of the second root revokes the issuer; the bundled list of the first root revokes another",
      input(withList(liveOther), {
        roots,
        state: { ...EMPTY_STATE, revocations: { [second.kid]: { seq: 3, token: secondList } } },
      }),
      {
        ...revokedStatus,
        state: {
          ...EMPTY_STATE,
          maxSeenNow: NOW,
          revocations: { [second.kid]: { seq: 3, token: secondList }, [rootLive.kid]: { seq: 4, token: liveOther } },
        },
      },
    ),
    bundleVector(
      "revocation/bundled-seq-lower-ignored",
      "Bundled list with a lower seq than the stored one of the same root does not apply",
      input(withList(bundledLower), {
        state: { ...EMPTY_STATE, revocations: { [rootLive.kid]: { seq: 10, token: storedHigher } } },
      }),
      {
        result: "valid",
        ...entitled,
        state: {
          ...EMPTY_STATE,
          maxIat: NOW,
          maxSeenNow: NOW,
          maxIatBySub: { [context.license.sub]: NOW },
          revocations: { [rootLive.kid]: { seq: 10, token: storedHigher } },
        },
      },
    ),
    bundleVector(
      "revocation/stored-list-of-removed-root",
      "Stored list of a root that is no longer configured is dropped silently",
      input(validBundle, { state: { ...EMPTY_STATE, revocations: { [unknown.kid]: { seq: 1, token: unknownList } } } }),
      {
        result: "valid",
        ...entitled,
        state: { ...EMPTY_STATE, maxIat: NOW, maxSeenNow: NOW, maxIatBySub: { [context.license.sub]: NOW } },
      },
    ),
    bundleVector(
      "revocation/dev-static-revoked-issuers",
      "Dev document revoked through revokedIssuers",
      input(licenseBundle(devCertificate, devLicense), { devRoot: rootDev.encoded, revokedIssuers: [ISSUER_SUB] }),
      revokedStatus,
      { build: "dev-root" },
    ),
    bundleVector(
      "revocation/dev-root-list-ignored",
      "The devRoot does not sign revocation lists: ignored, the dev bundle is accepted",
      input(licenseBundle(devCertificate, devLicense, devList), { devRoot: rootDev.encoded }),
      ignored,
      { build: "dev-root" },
    ),
    {
      id: "revocation/list-seq-lower-ignored",
      kind: "revocation",
      description: "List with a lower seq than the stored one of its root keeps the stored one",
      input: listInput(bundledLower, { state: { revocations: { [rootLive.kid]: { seq: 10, token: storedHigher } } } }),
      expected: {
        result: "ok",
        revoked: [OTHER_ISSUER_SUB],
        warnings: [],
        state: { revocations: { [rootLive.kid]: { seq: 10, token: storedHigher } } },
      },
    },
    {
      id: "revocation/list-seq-higher-replaces",
      kind: "revocation",
      description: "List with a higher seq replaces the stored one of its root",
      input: listInput(storedHigher, { state: { revocations: { [rootLive.kid]: { seq: 5, token: bundledLower } } } }),
      expected: {
        result: "ok",
        revoked: [OTHER_ISSUER_SUB],
        warnings: [],
        state: { revocations: { [rootLive.kid]: { seq: 10, token: storedHigher } } },
      },
    },
    {
      id: "revocation/list-union-of-two-roots",
      kind: "revocation",
      description: "The revoked set is the union of the lists of every configured root",
      input: listInput(liveOther, { roots, state: { revocations: { [second.kid]: { seq: 3, token: secondList } } } }),
      expected: {
        result: "ok",
        revoked: [ISSUER_SUB, OTHER_ISSUER_SUB],
        warnings: [],
        state: {
          revocations: { [second.kid]: { seq: 3, token: secondList }, [rootLive.kid]: { seq: 4, token: liveOther } },
        },
      },
    },
    {
      id: "revocation/list-other-root-ignored",
      kind: "revocation",
      description: "List signed by a root that is not configured",
      input: listInput(unknownList),
      expected: { result: "ok", revoked: [], warnings: ["revocation_ignored"], state: { revocations: {} } },
    },
    {
      id: "revocation/list-501-entries",
      kind: "revocation",
      description: "List over the 500 entry cap is ignored as a whole",
      input: listInput(list501),
      expected: { result: "ok", revoked: [], warnings: ["revocation_ignored"], state: { revocations: {} } },
    },
  ];
}

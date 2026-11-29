import { isDeepStrictEqual } from "node:util";
import { distributionBrandVersions } from "@marquekey/db/enterprise/distribution";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { brandBundleOf, brandIssuerOf, readBrandDocument, signBrandDocument } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { type Deps, type Principal, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { distributionSigner } from "../../trust/trust.distribution.ts";
import { assertSigningActive, eventOf } from "../../trust/trust.service.ts";
import { assetsOf, type BrandRow, ownedBrand, type VersionRow, versionOf } from "./distribution.brands.ts";
import { activeDistributionIssuer, distributionIssuerJwk, issuerOfKid } from "./distribution.issuers.ts";
import { storedZip } from "./distribution.zip.ts";

const BUNDLE_FILE = "brand.bundle";
const NOT_SIGNED = defineMessage("version {version} of this brand is not signed");

type ActiveIssuer = Awaited<ReturnType<typeof activeDistributionIssuer>>;

function expiryOf(deps: Pick<Deps, "now">, issuer: ActiveIssuer, expiresAt: string | undefined) {
  const exp = expiresAt === undefined ? issuer.exp : new Date(expiresAt);
  if (exp <= deps.now()) {
    throw new AppError(
      "invalid_request",
      defineMessage("expiresAt: the expiry date must be in the future"),
      {},
      { setting: "expiresAt" },
    );
  }
  if (exp > issuer.exp) {
    throw new AppError(
      "invalid_request",
      defineMessage("expiresAt: the brand cannot expire after the certificate ({certificateExp})"),
      { certificateExp: issuer.exp.toISOString() },
      { setting: "expiresAt" },
    );
  }
  return numericDate(exp);
}

async function documentOf(tx: Tx, brand: BrandRow, version: VersionRow, scope: TenantScope) {
  const assets = await assetsOf(tx, brand, version.assets);
  return {
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: brand.id,
    ver: version.version,
    brand: version.brand,
    assets: assets.map(({ reference }) => reference),
  };
}

function invalidSignature() {
  return new AppError(
    "distribution_signature_invalid",
    defineMessage("the token is not a signature of this version of the brand by its distribution issuer"),
  );
}

async function acceptedRootToken(
  issuer: ActiveIssuer,
  document: Awaited<ReturnType<typeof documentOf>>,
  token: string,
  exp: number,
) {
  const claims = await readBrandDocument(token, { jwk: distributionIssuerJwk(issuer.row) }).catch(() => {
    throw invalidSignature();
  });
  const isThisBrand =
    claims.iss === issuer.row.kid &&
    claims.aud === document.product &&
    claims.mod === document.mode &&
    claims.sub === document.sub &&
    claims.ver === document.ver &&
    isDeepStrictEqual(claims.brand, document.brand) &&
    isDeepStrictEqual(claims.assets, document.assets);
  if (!isThisBrand || claims.exp > exp || claims.exp <= claims.iat) {
    throw invalidSignature();
  }
  return { token, claims };
}

async function signedDocument(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  issuer: ActiveIssuer,
  document: Awaited<ReturnType<typeof documentOf>>,
  input: { exp: number; document?: string | undefined },
) {
  if (issuer.row.custody !== "root_app") {
    const signer = await distributionSigner(deps, tx, scope, issuer.row);
    return signBrandDocument((message) => signer.sign(message), {
      ...document,
      kid: issuer.row.kid,
      now: numericDate(deps.now()),
      exp: input.exp,
      verifyWith: distributionIssuerJwk(issuer.row),
    });
  }
  if (input.document !== undefined) {
    return acceptedRootToken(issuer, document, input.document, numericDate(issuer.exp));
  }
  throw new AppError(
    "distribution_root_signature_required",
    defineMessage("sign this brand in the root app"),
    {},
    { request: { kid: issuer.row.kid, ...document, exp: input.exp } },
  );
}

export async function signDistributionBrand(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { expiresAt?: string | undefined; document?: string | undefined },
) {
  return deps.db.transaction(async (tx) => {
    await assertSigningActive(tx);
    const brand = await ownedBrand(tx, principal, id, "update");
    const scope = scopeOf(brand);
    const version = await versionOf(tx, brand, brand.currentVersion);
    const issuer = await activeDistributionIssuer(tx, deps, scope);
    const document = await documentOf(tx, brand, version, scope);
    const exp = expiryOf(deps, issuer, input.expiresAt);
    const { token, claims } = await signedDocument(deps, tx, scope, issuer, document, {
      exp,
      document: input.document,
    });
    const now = deps.now();
    const expiresAt = fromNumericDate(claims.exp);
    await tx
      .update(distributionBrandVersions)
      .set({ token, signedAt: now, exp: expiresAt })
      .where(
        and(
          eq(distributionBrandVersions.distributionBrandId, brand.id),
          eq(distributionBrandVersions.version, version.version),
        ),
      );
    await recordForPrincipal(tx, principal, {
      action: "distribution.brand_signed",
      ...eventOf(scope, now),
      data: {
        brandId: brand.id,
        version: version.version,
        kid: issuer.row.kid,
        exp: claims.exp,
        assets: document.assets.map(({ kind, sha256 }) => ({ kind, sha256 })),
      },
    });
    return {
      brandId: brand.id,
      version: version.version,
      issuer: issuer.row.kid,
      bundle: brandBundleOf(issuer.certificate, token),
      expiresAt: expiresAt.toISOString(),
      assets: document.assets,
    };
  });
}

export async function downloadBrandBundle(deps: Deps, principal: Principal, id: string, requested?: number) {
  const brand = await ownedBrand(deps.db, principal, id);
  const version = await versionOf(deps.db, brand, requested ?? brand.currentVersion);
  if (version.token === null || version.signedAt === null) {
    throw new AppError("distribution_brand_not_signed", NOT_SIGNED, { version: version.version });
  }
  const scope = scopeOf(brand);
  const issuer = await issuerOfKid(deps.db, scope, brandIssuerOf(version.token));
  if (issuer.certificate === null) {
    throw new AppError("distribution_brand_not_signed", NOT_SIGNED, { version: version.version });
  }
  const assets = await assetsOf(deps.db, brand, version.assets);
  return {
    filename: `${brand.id}-v${version.version}.zip`,
    bytes: storedZip(
      [
        { name: BUNDLE_FILE, bytes: new TextEncoder().encode(brandBundleOf(issuer.certificate, version.token)) },
        ...assets.map(({ reference, bytes }) => ({ name: reference.path, bytes })),
      ],
      version.signedAt,
    ),
  };
}

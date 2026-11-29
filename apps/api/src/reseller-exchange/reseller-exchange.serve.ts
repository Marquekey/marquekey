import { resellers } from "@marquekey/db/resellers";
import { defineMessage } from "@marquekey/i18n";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { hashSecret } from "@marquekey/platform/secrets";
import { rootKidOf } from "@marquekey/root-signing";
import { and, eq, sql } from "drizzle-orm";
import { type BaseDeps, type Deps, scopeOf } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { activeRoots, resellerCertificates } from "../trust/trust.multiroot.ts";
import { activeResellerIssuerOf } from "../trust/trust.resellers.ts";
import { modeOf } from "../trust/trust.service.ts";

type ResellerRow = typeof resellers.$inferSelect;

function invalidToken() {
  return new AppError(
    "credential_invalid",
    defineMessage("send a valid exchange token as Authorization: Bearer mk_rsx_..."),
  );
}

export async function activeServerCertificate(db: Deps["db"], reseller: ResellerRow) {
  const issuer = await activeResellerIssuerOf(db, scopeOf(reseller), reseller.id);
  if (!issuer?.certificate || !issuer.nbf || !issuer.exp) {
    throw new AppError(
      "reseller_certificate_missing",
      defineMessage("the reseller has no active issuer certified by the root of this product"),
    );
  }
  const scope = scopeOf(reseller);
  const stored = await resellerCertificates(db, scope, issuer);
  const certificates = [];
  for (const root of await activeRoots(db, scope, await modeOf(db, scope, "none"))) {
    const certificate = stored.find((row) => row.rootId === root.id);
    if (certificate) {
      certificates.push({
        rootKid: await rootKidOf(root.publicKey),
        minVersion: root.minVersion,
        certificate: certificate.token,
        exp: certificate.exp.toISOString(),
      });
    }
  }
  return {
    resellerId: reseller.id,
    productId: reseller.productId,
    mode: reseller.mode,
    kid: issuer.kid,
    certificate: issuer.certificate,
    nbf: issuer.nbf.toISOString(),
    exp: issuer.exp.toISOString(),
    certificates,
  };
}

export async function resellerOfExchangeToken<D extends BaseDeps>(deps: D, token: string) {
  if (!token.startsWith(KEY_PREFIXES.resellerExchangeToken.prefix)) {
    throw invalidToken();
  }
  const hash = hashSecret(token);
  const [found] = await deps.db.execute<{ vendorId: string | null }>(
    sql`select reseller_exchange_vendor_id(${hash}) as "vendorId"`,
  );
  if (!found?.vendorId) {
    throw invalidToken();
  }
  const scoped = await withVendor(deps, found.vendorId);
  const [reseller] = await scoped.db
    .select()
    .from(resellers)
    .where(and(eq(resellers.vendorId, found.vendorId), eq(resellers.exchangeTokenHash, hash)));
  if (!reseller) {
    throw invalidToken();
  }
  return { scoped, reseller };
}

export async function exchangeCertificate(deps: Deps, reseller: ResellerRow) {
  return activeServerCertificate(deps.db, reseller);
}

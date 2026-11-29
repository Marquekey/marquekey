import { rootDistributionIssuers, rootKeys } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type BrandContent,
  distributionPolicy,
  generateKeyPair,
  issuerRequestFor,
  signBrandDocument,
  signIssuerCertificate,
  signingKeyOf,
} from "@marquekey/root-signing";
import { desc, eq } from "drizzle-orm";
import type { Deps, SessionUser } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { lockedRootKey, revokedKids } from "../../root-keys/root-keys.service.ts";
import { recordSignature } from "../../signatures/signatures.service.ts";

export interface DistributionIssuerInput {
  rootKid: string;
  days: number;
  graceDays: number;
}

export interface BrandRequest extends BrandContent {
  kid: string;
  product: string;
  mode: "test" | "live";
  exp: number;
}

export async function listDistributionIssuers(deps: Deps) {
  const rows = await deps.db
    .select({ issuer: rootDistributionIssuers, root: rootKeys })
    .from(rootDistributionIssuers)
    .innerJoin(rootKeys, eq(rootKeys.kid, rootDistributionIssuers.rootKid))
    .orderBy(desc(rootDistributionIssuers.createdAt), desc(rootDistributionIssuers.kid));
  const roots = new Map(rows.map(({ root }) => [root.kid, root]));
  const revoked = new Map(
    await Promise.all([...roots.values()].map(async (root) => [root.kid, await revokedKids(root)] as const)),
  );
  const seen = new Set<string>();
  return rows.map(({ issuer, root }) => {
    const isRevoked = revoked.get(root.kid)?.includes(issuer.kid) ?? false;
    const isNewest = !seen.has(root.kid);
    seen.add(root.kid);
    return {
      kid: issuer.kid,
      rootKid: root.kid,
      productId: root.productId,
      mode: root.mode,
      certificate: issuer.certificate,
      exp: issuer.exp.toISOString(),
      createdAt: issuer.createdAt.toISOString(),
      isActive: isNewest && !isRevoked,
      isRevoked,
    };
  });
}

export async function createDistributionIssuer(deps: Deps, user: SessionUser, input: DistributionIssuerInput) {
  return deps.db.transaction(async (tx) => {
    const { row, signer } = await lockedRootKey(tx, input.rootKid);
    const at = deps.now();
    const now = numericDate(at);
    const sub = newId("dis_", at);
    const lifetimeSeconds = input.days * SECONDS.day;
    const policy = distributionPolicy(lifetimeSeconds);
    const pair = await generateKeyPair();
    const request = await issuerRequestFor({
      key: pair,
      product: row.productId,
      mode: row.mode,
      sub,
      want: policy,
      now,
    });
    const signed = await signIssuerCertificate(signer, {
      product: row.productId,
      request,
      policy,
      now,
      lifetimeSeconds,
      graceSeconds: input.graceDays * SECONDS.day,
      newSub: () => sub,
      forceSub: true,
    });
    await tx.insert(rootDistributionIssuers).values({
      kid: sub,
      rootKid: row.kid,
      publicKey: pair.jwk.x,
      privateKey: pair.privateKey,
      certificate: signed.token,
      exp: fromNumericDate(signed.claims.exp),
      createdAt: at,
    });
    await tx
      .update(rootKeys)
      .set({ subs: [...new Set([...row.subs, sub])].sort(), subKeys: { ...row.subKeys, [sub]: pair.jwk.x } })
      .where(eq(rootKeys.kid, row.kid));
    await recordSignature(tx, {
      rootKid: row.kid,
      typ: "issuer+jwt",
      subject: sub,
      token: signed.token,
      at,
      userId: user.id,
    });
    return {
      kid: sub,
      rootKid: row.kid,
      productId: row.productId,
      mode: row.mode,
      certificate: signed.token,
      exp: fromNumericDate(signed.claims.exp).toISOString(),
      createdAt: at.toISOString(),
      isActive: true,
      isRevoked: false,
    };
  });
}

function invalidRequest() {
  return new AppError(
    "invalid_request",
    defineMessage("this brand request is not for a distribution issuer of this root, or it outlives its certificate"),
  );
}

async function newestIssuerKid(db: Deps["db"], rootKid: string) {
  const [newest] = await db
    .select({ kid: rootDistributionIssuers.kid })
    .from(rootDistributionIssuers)
    .where(eq(rootDistributionIssuers.rootKid, rootKid))
    .orderBy(desc(rootDistributionIssuers.createdAt), desc(rootDistributionIssuers.kid))
    .limit(1);
  return newest?.kid;
}

export async function signBrandRequest(deps: Deps, user: SessionUser, request: BrandRequest) {
  const [row] = await deps.db
    .select({ issuer: rootDistributionIssuers, root: rootKeys })
    .from(rootDistributionIssuers)
    .innerJoin(rootKeys, eq(rootKeys.kid, rootDistributionIssuers.rootKid))
    .where(eq(rootDistributionIssuers.kid, request.kid));
  if (!row) {
    throw invalidRequest();
  }
  const at = deps.now();
  const now = numericDate(at);
  const [revoked, newest] = await Promise.all([revokedKids(row.root), newestIssuerKid(deps.db, row.root.kid)]);
  const isValid =
    !revoked.includes(request.kid) &&
    newest === request.kid &&
    row.root.productId === request.product &&
    row.root.mode === request.mode &&
    request.exp <= numericDate(row.issuer.exp) &&
    request.exp > now;
  if (!isValid) {
    throw invalidRequest();
  }
  const jwk = { kty: "OKP", crv: "Ed25519", x: row.issuer.publicKey } as const;
  const signingKey = await signingKeyOf(jwk, row.issuer.privateKey);
  const signMessage = async (message: Uint8Array) =>
    new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey, new Uint8Array(message)));
  const { token } = await signBrandDocument(signMessage, { ...request, now, verifyWith: jwk }).catch(() => {
    throw invalidRequest();
  });
  await recordSignature(deps.db, {
    rootKid: row.root.kid,
    typ: "brand+jwt",
    subject: request.sub,
    token,
    at,
    userId: user.id,
  });
  return { token };
}

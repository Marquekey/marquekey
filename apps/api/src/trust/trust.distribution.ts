import type { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import {
  distributionPolicy,
  generateKeyPair,
  issuerRequestFor,
  reissueIssuerCertificate,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { claimKmsKey, kmsSigningKey } from "../enterprise/kms/kms.signer.ts";
import type { Deps, TenantScope, Tx } from "../infra/context.ts";
import {
  type Db,
  distributionIssuerAad,
  issuerJwk,
  type ModeRow,
  openRoot,
  sealedSigningKey,
  sealFor,
} from "./trust.service.ts";
import { keyEncryptionSigner, type Signer } from "./trust.sign.ts";

type DistributionIssuerRow = typeof distributionIssuers.$inferSelect;

export interface DistributionLifetime {
  lifetimeSeconds: number;
  graceSeconds: number;
}

async function distributionKey(deps: Deps, tx: Tx, scope: TenantScope, kid: string, kmsKeyId: string | undefined) {
  if (kmsKeyId !== undefined) {
    const key = await claimKmsKey(deps, tx, { vendorId: scope.vendorId, id: kmsKeyId, purpose: "distribution" });
    return {
      request: { jwk: issuerJwk(key), signingKey: await kmsSigningKey(deps, tx, scope.vendorId, key.id) },
      values: { privateKeyEnc: null, kmsKeyId: key.id, custody: "kms" as const },
    };
  }
  const pair = await generateKeyPair();
  const privateKeyEnc = await sealFor(deps, tx, scope.vendorId, pair.privateKey, distributionIssuerAad(scope, kid));
  return { request: pair, values: { privateKeyEnc, custody: "server" as const } };
}

export async function certifyDistributionOnServer(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: ModeRow,
  input: { kmsKeyId: string | undefined; lifetime: DistributionLifetime },
) {
  const root = await openRoot(deps, tx, scope, mode);
  const now = deps.now();
  const kid = newId("dis_", now);
  const key = await distributionKey(deps, tx, scope, kid, input.kmsKeyId);
  const policy = distributionPolicy(input.lifetime.lifetimeSeconds);
  const request = await issuerRequestFor({
    key: key.request,
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: kid,
    want: policy,
    now: numericDate(now),
  });
  const signed = await signIssuerCertificate(root.signer, {
    product: scope.productId,
    request,
    policy,
    now: numericDate(now),
    ...input.lifetime,
    newSub: () => kid,
    forceSub: true,
  });
  return {
    kid,
    publicKey: key.request.jwk.pub,
    ...key.values,
    certificate: signed.token,
    exp: fromNumericDate(signed.claims.exp),
  };
}

export async function reissueDistributionCertificate(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: ModeRow,
  input: { row: Pick<DistributionIssuerRow, "kid" | "publicKey">; lifetime: DistributionLifetime },
) {
  const root = await openRoot(deps, tx, scope, mode);
  return reissueIssuerCertificate(root.signer, {
    product: scope.productId,
    sub: input.row.kid,
    jwk: issuerJwk(input.row),
    policy: distributionPolicy(input.lifetime.lifetimeSeconds),
    now: numericDate(deps.now()),
    ...input.lifetime,
  });
}

export async function distributionSigner(
  deps: Deps,
  db: Db,
  scope: TenantScope,
  row: DistributionIssuerRow,
): Promise<Signer> {
  const signingKey = await sealedSigningKey(deps, db, scope.vendorId, row, distributionIssuerAad(scope, row.kid));
  return keyEncryptionSigner(row.publicKey, signingKey);
}

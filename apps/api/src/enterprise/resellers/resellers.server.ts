import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { resellers } from "@marquekey/db/resellers";
import { defineMessage } from "@marquekey/i18n";
import { hashSecret } from "@marquekey/platform/secrets";
import { and, eq } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import { type Actor, type Deps, type Principal, scopeOf, type TenantScope } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { activeServerCertificate } from "../../reseller-exchange/reseller-exchange.serve.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { readResellerRequest, registerServerIssuer, signResellerRequest } from "../../trust/trust.resellers.ts";
import { modeOf } from "../../trust/trust.service.ts";
import { assertServerCertifiable, issuerOf, issuerView, recordInstalled, resellerPolicy } from "./resellers.issuers.ts";
import {
  markResellerCertified,
  newExchangeToken,
  ownedReseller,
  type ResellerRow,
  resellerNotFound,
  resellerScope,
} from "./resellers.service.ts";

function assertServer(row: ResellerRow) {
  if (row.topology !== "server") {
    throw new AppError("invalid_request", defineMessage("this reseller operates inside this server"));
  }
}

async function isOwnIssuer(deps: Deps, scope: TenantScope, resellerId: string, kid: string) {
  const [row] = await deps.db
    .select({ kid: resellerIssuers.kid })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.resellerId, resellerId),
        eq(resellerIssuers.kid, kid),
      ),
    );
  return row !== undefined;
}

export async function acceptResellerRequest(deps: Deps, current: ResellerRow, request: string, actor: Actor) {
  assertServer(current);
  assertServerCertifiable(current);
  const scope = scopeOf(current);
  const id = current.id;
  const { kid, publicKey } = await readResellerRequest(deps, scope, request);
  const isFirstOfPlan = current.status === "pending_certificate" && current.planId !== null;
  if (!isFirstOfPlan && !(await isOwnIssuer(deps, scope, id, kid))) {
    await assertCapabilityEnabled(deps, "resellers.issuers", current.vendorId);
  }
  const isPending = await deps.db.transaction(async (tx) => {
    const [reseller] = await tx
      .select()
      .from(resellers)
      .where(and(eq(resellers.vendorId, current.vendorId), eq(resellers.id, id)))
      .for("update");
    if (!reseller) {
      throw resellerNotFound();
    }
    assertServerCertifiable(reseller);
    const modeRow = await modeOf(tx, scope, "update");
    await registerServerIssuer(deps, tx, scope, { resellerId: id, kid, publicKey });
    if (modeRow.trustMode !== "simple") {
      return true;
    }
    const signed = await signResellerRequest(deps, tx, scope, {
      resellerId: id,
      kid,
      request,
      policy: await resellerPolicy(tx, reseller),
    });
    await markResellerCertified(tx, reseller);
    await recordInstalled(tx, actor, reseller, { kid, exp: signed.claims.exp }, deps.now());
    return false;
  });
  return { issuer: issuerView(await issuerOf(deps.db, scope, id, kid)), request: isPending ? request : null };
}

export async function uploadResellerRequest(deps: Deps, principal: Principal, id: string, request: string) {
  await assertOwnerProof(deps, principal);
  const current = await ownedReseller(deps.db, principal, id);
  return acceptResellerRequest(deps, current, request, principalActor(principal));
}

export async function getResellerCertificate(deps: Deps, principal: Principal, id: string) {
  const reseller = await ownedReseller(deps.db, principal, id);
  assertServer(reseller);
  return activeServerCertificate(deps.db, reseller);
}

export async function regenerateExchangeToken(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  const exchangeToken = newExchangeToken();
  await deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    assertServer(reseller);
    await tx
      .update(resellers)
      .set({ exchangeTokenHash: hashSecret(exchangeToken) })
      .where(and(eq(resellers.vendorId, reseller.vendorId), eq(resellers.id, reseller.id)));
    await recordForPrincipal(tx, principal, {
      action: "reseller.exchange_token_regenerated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: deps.now(),
      data: { resellerId: reseller.id },
    });
  });
  return { exchangeToken };
}

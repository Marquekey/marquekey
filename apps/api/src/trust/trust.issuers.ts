import type { Mode } from "@marquekey/contracts/primitives";
import { issuerKeys } from "@marquekey/db/trust";
import { defineMessage } from "@marquekey/i18n";
import { and } from "drizzle-orm";
import { claimKmsKey } from "../enterprise/kms/kms.signer.ts";
import { actorOf, type Deps, type Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import {
  certifyNewIssuer,
  createIssuerKey,
  issuerRequestOf,
  issuerView,
  recordInstalled,
  signForKey,
} from "./trust.certificates.ts";
import {
  assertSigningActive,
  issuerJwk,
  issuerSigningKey,
  keyOf,
  keyScope,
  keysOf,
  modeOf,
  openRoot,
  principalScope,
  writableModeOf,
} from "./trust.service.ts";

const ISSUER_KEYS_ORDER: Keyset = { sort: issuerKeys.createdAt, id: issuerKeys.kid, direction: "desc" };

export async function listIssuers(
  deps: Deps,
  principal: Principal,
  productId: string,
  mode: Mode,
  request: PageRequest,
) {
  const scope = principalScope(principal, productId, mode);
  await modeOf(deps.db, scope, "none");
  const window = await pageWindow(deps.db, request, "iss_");
  const rows = await deps.db
    .select()
    .from(issuerKeys)
    .where(and(keysOf(scope), afterPosition(window, ISSUER_KEYS_ORDER)))
    .orderBy(...orderOf(ISSUER_KEYS_ORDER))
    .limit(window.limit + 1);
  const page = toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.kid }),
    (row) => row,
  );
  return {
    data: await Promise.all(page.data.map((row) => issuerView(deps.db, scope, row))),
    nextCursor: page.nextCursor,
  };
}

export async function rotateIssuer(deps: Deps, principal: Principal, productId: string, mode: Mode, kmsKeyId?: string) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  const actor = actorOf(principal);
  const { kid, isPending } = await deps.db.transaction(async (tx) => {
    const modeRow = await writableModeOf(deps, tx, scope);
    const kmsKey = kmsKeyId
      ? await claimKmsKey(deps, tx, { vendorId: scope.vendorId, id: kmsKeyId, purpose: "issuer" })
      : null;
    if (modeRow.trustMode === "chain") {
      return { kid: (await createIssuerKey(deps, tx, actor, scope, kmsKey)).kid, isPending: true };
    }
    return {
      kid: await certifyNewIssuer(deps, tx, actor, scope, await openRoot(deps, tx, scope, modeRow), kmsKey),
      isPending: false,
    };
  });
  const key = await keyOf(deps.db, principal, kid);
  return {
    issuer: await issuerView(deps.db, scope, key),
    request: isPending ? await issuerRequestOf(deps, scope, key) : null,
  };
}

export async function renewIssuer(deps: Deps, principal: Principal, kid: string) {
  await assertOwnerProof(deps, principal);
  const scope = keyScope(await keyOf(deps.db, principal, kid));
  const isPending = await deps.db.transaction(async (tx) => {
    await assertSigningActive(tx);
    const modeRow = await writableModeOf(deps, tx, scope);
    const key = await keyOf(tx, principal, kid);
    if (key.status === "retired") {
      throw new AppError("key_retired", defineMessage("the issuer key {kid} is retired"), { kid });
    }
    if (modeRow.trustMode === "chain") {
      return true;
    }
    const root = await openRoot(deps, tx, scope, modeRow);
    const signingKey = await issuerSigningKey(deps, tx, scope, key);
    const signed = await signForKey(deps, tx, scope, root, { kid, jwk: issuerJwk(key), signingKey });
    await recordInstalled(tx, actorOf(principal), scope, {
      kid,
      claims: signed.claims,
      scheduled: false,
      at: deps.now(),
    });
    return false;
  });
  const key = await keyOf(deps.db, principal, kid);
  return {
    issuer: await issuerView(deps.db, scope, key),
    request: isPending ? await issuerRequestOf(deps, scope, key) : null,
  };
}

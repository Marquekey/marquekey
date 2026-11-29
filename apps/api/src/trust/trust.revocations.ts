import type { LiveOrTest, Mode } from "@marquekey/contracts/primitives";
import { distributionIssuerCertificates, distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuerCertificates, resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { resellers } from "@marquekey/db/resellers";
import { issuerCertificates, issuerKeys, revocationLists, revokedIssuers } from "@marquekey/db/trust";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { addSeconds, fromNumericDate, numericDate } from "@marquekey/platform/time";
import {
  REVOCATION_ENTRIES_MAX,
  type RevocationList,
  readRevocationList,
  signRevocationList,
} from "@marquekey/root-signing";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import {
  type Actor,
  actorOf,
  type Deps,
  type Principal,
  scopeOf,
  type TenantScope,
  type Tx,
} from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { withHostVendor } from "../infra/host.ts";
import { vendorOfProduct } from "../infra/products.ts";
import { instanceSetting } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { certifyNewIssuer, currentCertificate } from "./trust.certificates.ts";
import { kidsCertifiedBy, revocationRoots } from "./trust.multiroot.ts";
import {
  certificateCeilingSchema,
  type Db,
  eventOf,
  keyOf,
  keyScope,
  keysOf,
  latestRevocation,
  type ModeRow,
  modeOf,
  type OpenRoot,
  openRoot,
  openRootRow,
  principalScope,
  type RootRow,
  revokedOf,
  rootRequired,
  setModeTrust,
  signsOnServer,
  writableModeOf,
} from "./trust.service.ts";

async function trustedUntil(db: Db, scope: TenantScope, kids: readonly string[]): Promise<Map<string, Date>> {
  if (kids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ kid: issuerCertificates.kid, exp: issuerCertificates.exp, ceiling: issuerCertificates.ceiling })
    .from(issuerCertificates)
    .where(
      and(
        eq(issuerCertificates.vendorId, scope.vendorId),
        eq(issuerCertificates.productId, scope.productId),
        eq(issuerCertificates.mode, scope.mode),
        inArray(issuerCertificates.kid, [...kids]),
      ),
    );
  const resellerRows = await db
    .select({ kid: resellerIssuers.kid, certificate: resellerIssuers.certificate })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        inArray(resellerIssuers.kid, [...kids]),
        isNotNull(resellerIssuers.certificate),
      ),
    );
  const otherRoots = await db
    .select({ kid: resellerIssuerCertificates.kid, certificate: resellerIssuerCertificates.token })
    .from(resellerIssuerCertificates)
    .where(
      and(
        eq(resellerIssuerCertificates.vendorId, scope.vendorId),
        eq(resellerIssuerCertificates.productId, scope.productId),
        eq(resellerIssuerCertificates.mode, scope.mode),
        inArray(resellerIssuerCertificates.kid, [...kids]),
      ),
    );
  const distributionRows = await db
    .select({ kid: distributionIssuers.kid, certificate: distributionIssuers.certificate })
    .from(distributionIssuers)
    .where(
      and(
        eq(distributionIssuers.vendorId, scope.vendorId),
        eq(distributionIssuers.productId, scope.productId),
        eq(distributionIssuers.mode, scope.mode),
        inArray(distributionIssuers.kid, [...kids]),
        isNotNull(distributionIssuers.certificate),
      ),
    );
  const distributionSides = await db
    .select({ kid: distributionIssuerCertificates.kid, certificate: distributionIssuerCertificates.token })
    .from(distributionIssuerCertificates)
    .where(
      and(
        eq(distributionIssuerCertificates.vendorId, scope.vendorId),
        eq(distributionIssuerCertificates.productId, scope.productId),
        eq(distributionIssuerCertificates.mode, scope.mode),
        inArray(distributionIssuerCertificates.kid, [...kids]),
      ),
    );
  for (const row of [...resellerRows, ...otherRoots, ...distributionRows, ...distributionSides]) {
    const claims = parseCompactJws(row.certificate ?? "", ISSUER_TYP).payload;
    rows.push({ kid: row.kid, exp: fromNumericDate(Number(claims.exp)), ceiling: claims });
  }
  const graceSchema = certificateCeilingSchema.pick({ grace: true });
  const until = new Map<string, Date>();
  for (const row of rows) {
    const { grace } = graceSchema.parse(row.ceiling);
    const end = addSeconds(row.exp, grace);
    const known = until.get(row.kid);
    if (!known || end > known) {
      until.set(row.kid, end);
    }
  }
  return until;
}

async function revocationEntries(tx: Tx, scope: TenantScope, root: RootRow, now: Date) {
  const certified = await kidsCertifiedBy(tx, scope, root);
  const rows = (
    await tx
      .select({ kid: revokedIssuers.kid, revokedAt: revokedIssuers.revokedAt, rootId: revokedIssuers.rootId })
      .from(revokedIssuers)
      .where(revokedOf(scope))
  ).filter((row) => row.rootId === root.id || certified.has(row.kid));
  const until = await trustedUntil(
    tx,
    scope,
    rows.map((row) => row.kid),
  );
  return rows
    .filter((row) => (until.get(row.kid) ?? now) >= now)
    .map((row) => ({ kid: row.kid, at: numericDate(row.revokedAt) }));
}

export async function publishRevocations(deps: Deps, tx: Tx, scope: TenantScope, root: OpenRoot) {
  const now = deps.now();
  const revoked = await revocationEntries(tx, scope, root.row, now);
  if (revoked.length > REVOCATION_ENTRIES_MAX) {
    throw new AppError(
      "revocation_list_full",
      defineMessage("the revocation list of this root already holds {max} issuers"),
      { max: REVOCATION_ENTRIES_MAX },
    );
  }
  const previous = await latestRevocation(tx, scope, root.row.id);
  const list = await signRevocationList(root.signer, {
    product: scope.productId,
    previousSeq: previous?.seq ?? null,
    revoked,
    now: numericDate(now),
  });
  await tx
    .insert(revocationLists)
    .values({ ...scope, rootId: root.row.id, seq: list.seq, token: list.token, createdAt: now });
  return list.seq;
}

export async function publishAllRevocations(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: ModeRow,
  rootId: string,
): Promise<number | null> {
  let seq: number | null = null;
  for (const row of await revocationRoots(tx, scope, mode, deps.now())) {
    if (!signsOnServer(row)) {
      continue;
    }
    const published = await publishRevocations(deps, tx, scope, await openRootRow(deps, tx, scope, row));
    seq = row.id === rootId ? published : seq;
  }
  return seq;
}

export async function revokeKid(tx: Tx, scope: TenantScope, input: { rootId: string; kid: string; at: Date }) {
  const inserted = await tx
    .insert(revokedIssuers)
    .values({ ...scope, rootId: input.rootId, kid: input.kid, revokedAt: input.at })
    .onConflictDoNothing()
    .returning({ kid: revokedIssuers.kid });
  await tx
    .update(issuerKeys)
    .set({ status: "retired" })
    .where(and(keysOf(scope), eq(issuerKeys.kid, input.kid), ne(issuerKeys.status, "retired")));
  await tx
    .update(resellerIssuers)
    .set({ status: "revoked" })
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.kid, input.kid),
      ),
    );
  await tx
    .update(distributionIssuers)
    .set({ status: "revoked" })
    .where(
      and(
        eq(distributionIssuers.vendorId, scope.vendorId),
        eq(distributionIssuers.productId, scope.productId),
        eq(distributionIssuers.mode, scope.mode),
        eq(distributionIssuers.kid, input.kid),
      ),
    );
  return inserted.length > 0;
}

async function activeTenantIssuers(tx: Tx, scope: TenantScope, kids: ReadonlySet<string>): Promise<string[]> {
  if (kids.size === 0) {
    return [];
  }
  const rows = await tx
    .select({ kid: resellerIssuers.kid })
    .from(resellerIssuers)
    .innerJoin(
      resellers,
      and(eq(resellers.vendorId, resellerIssuers.vendorId), eq(resellers.id, resellerIssuers.resellerId)),
    )
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.status, "active"),
        eq(resellers.topology, "tenant"),
        inArray(resellerIssuers.kid, [...kids]),
      ),
    );
  return rows.map((row) => row.kid);
}

async function recordRevoked(
  tx: Tx,
  actor: Actor,
  scope: TenantScope,
  data: { kid: string; replacedBy: string | null; seq: number | null },
  at: Date,
) {
  await recordEvent(tx, actor, { action: "issuer.revoked", ...eventOf(scope, at), data });
}

export async function applyRevocationList(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  input: {
    scope: TenantScope;
    mode: ModeRow;
    root: RootRow;
    token: string;
    list: RevocationList;
    stale: "ignore" | "reject";
    origin?: "package";
  },
) {
  const { scope, mode, root, token, list } = input;
  const isPackage = input.origin === "package";
  const previous = await latestRevocation(tx, scope, root.id);
  if (previous && list.seq <= previous.seq) {
    if (input.stale === "ignore") {
      return;
    }
    throw new AppError("revocation_regression", defineMessage("the list is not newer than seq {seq}"), {
      seq: previous.seq,
    });
  }
  const listed = new Set(list.revoked.map((entry) => entry.kid));
  const dropped = previous
    ? (
        await readRevocationList(previous.token, {
          product: scope.productId,
          mode: testOrLive(scope.mode),
          publicKey: root.publicKey,
        })
      ).revoked
        .map((entry) => entry.kid)
        .filter((kid) => !listed.has(kid))
    : [];
  const now = deps.now();
  const until = await trustedUntil(tx, scope, dropped);
  const stillTrusted = dropped.filter((kid) => {
    const end = until.get(kid);
    return end ? end >= now : !isPackage;
  });
  if (stillTrusted.length > 0) {
    throw new AppError("revocation_regression", defineMessage("the list drops {kids}, still trusted"), {
      kids: stillTrusted.join(", "),
    });
  }
  const revokesActive = mode.activeIssuerKid !== null && listed.has(mode.activeIssuerKid);
  if (revokesActive && !isPackage) {
    throw new AppError(
      "certificate_missing",
      defineMessage("install the certificate of a new issuer before revoking {kid}, the active one"),
      { kid: mode.activeIssuerKid },
    );
  }
  const [tenantKid] = isPackage ? [] : await activeTenantIssuers(tx, scope, listed);
  if (tenantKid) {
    throw new AppError(
      "certificate_missing",
      defineMessage("install the certificate of a new issuer before revoking {kid}, the active one"),
      { kid: tenantKid },
    );
  }
  await tx.insert(revocationLists).values({ ...scope, rootId: root.id, seq: list.seq, token, createdAt: now });
  for (const entry of list.revoked) {
    const isNew = await revokeKid(tx, scope, {
      rootId: root.id,
      kid: entry.kid,
      at: fromNumericDate(entry.at),
    });
    if (isNew) {
      await recordRevoked(tx, actor, scope, { kid: entry.kid, replacedBy: null, seq: list.seq }, now);
    }
  }
  if (revokesActive) {
    await setModeTrust(tx, scope, { activeIssuerKid: null });
  }
}

async function replacementFor(deps: Deps, tx: Tx, actor: Actor, scope: TenantScope, mode: ModeRow, kid: string) {
  if (mode.trustMode === "chain") {
    throw new AppError(
      "certificate_missing",
      defineMessage("install the certificate of a new issuer before revoking {kid}, the active one"),
      { kid },
    );
  }
  return certifyNewIssuer(deps, tx, actor, scope, await openRoot(deps, tx, scope, mode));
}

export async function revokeIssuer(deps: Deps, principal: Principal, kid: string) {
  await assertOwnerProof(deps, principal);
  const scope = keyScope(await keyOf(deps.db, principal, kid));
  const actor = actorOf(principal);
  const outcome = await deps.db.transaction(async (tx) => {
    const mode = await writableModeOf(deps, tx, scope);
    const key = await keyOf(tx, principal, kid);
    const rootId = (await currentCertificate(tx, scope, kid))?.rootId ?? mode.rootId;
    if (!rootId) {
      throw rootRequired();
    }
    const replacedBy = key.status === "active" ? await replacementFor(deps, tx, actor, scope, mode, kid) : null;
    const now = deps.now();
    const isNew = await revokeKid(tx, scope, { rootId, kid, at: now });
    let seq: number | null = null;
    if (mode.trustMode === "simple") {
      seq = isNew
        ? await publishAllRevocations(deps, tx, scope, mode, rootId)
        : ((await latestRevocation(tx, scope, rootId))?.seq ?? null);
    }
    if (isNew) {
      await recordRevoked(tx, actor, scope, { kid, replacedBy, seq }, now);
    }
    return { activeKid: (await modeOf(tx, scope, "none")).activeIssuerKid, seq };
  });
  return { revokedKid: kid, activeKid: outcome.activeKid, seq: outcome.seq, revocationPending: outcome.seq === null };
}

async function rootOfList(candidates: readonly RootRow[], scope: TenantScope, token: string) {
  for (const root of candidates) {
    const list = await readRevocationList(token, {
      product: scope.productId,
      mode: testOrLive(scope.mode),
      publicKey: root.publicKey,
    }).catch(() => null);
    if (list) {
      return { root, list };
    }
  }
  throw new AppError(
    "invalid_revocation_list",
    defineMessage("the revocation list is not signed by the root of this product and mode"),
  );
}

export async function uploadRevocations(
  deps: Deps,
  principal: Principal,
  productId: string,
  mode: Mode,
  token: string,
) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  return deps.db.transaction(async (tx) => {
    const modeRow = await writableModeOf(deps, tx, scope);
    if (modeRow.trustMode !== "chain") {
      throw new AppError("invalid_request", defineMessage("this mode signs its revocation lists on the server"));
    }
    const candidates = await revocationRoots(tx, scope, modeRow, deps.now());
    if (candidates.length === 0) {
      throw rootRequired();
    }
    const { root, list } = await rootOfList(candidates, scope, token);
    await applyRevocationList(deps, tx, actorOf(principal), {
      scope,
      mode: modeRow,
      root,
      token,
      list,
      stale: "reject",
    });
    return { seq: list.seq, revoked: list.revoked.map((entry) => entry.kid) };
  });
}

export async function currentRevocation(db: Db, scope: TenantScope): Promise<string | null> {
  const mode = await modeOf(db, scope, "none");
  return mode.rootId ? ((await latestRevocation(db, scope, mode.rootId))?.token ?? null) : null;
}

export async function instanceRevocations(deps: Deps, hostname: string, query: { aud: string; mod: LiveOrTest }) {
  const maxAge = await instanceSetting(deps.db, "issuer.revocationsCacheSeconds");
  const vendorId = await vendorOfProduct(deps.db, query.aud);
  const scoped = vendorId === null ? null : await withHostVendor(deps, hostname, vendorId);
  if (scoped === null || vendorId === null) {
    return { tokens: [], maxAge };
  }
  const scope = scopeOf({ vendorId, productId: query.aud, mode: query.mod });
  const tokens: string[] = [];
  for (const { id } of await revocationRoots(scoped.db, scope, { rootId: null }, deps.now())) {
    const list = await latestRevocation(scoped.db, scope, id);
    if (list) {
      tokens.push(list.token);
    }
  }
  return { tokens, maxAge };
}

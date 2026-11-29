import type { LiveOrTest, Mode } from "@marquekey/contracts/primitives";
import { products } from "@marquekey/db/products";
import { issuerKeys, roots } from "@marquekey/db/trust";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { rootFileOf, rootKidOf } from "@marquekey/root-signing";
import { and, eq, ne } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { actorOf, type Deps, type Principal, type TenantScope } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { activeRoots, publicKeysOldestFirst } from "./trust.multiroot.ts";
import {
  certifiedKids,
  createModeTrust,
  currentRoot,
  type Db,
  eventOf,
  invalidRootFile,
  issuerThumbprintsOf,
  keysOf,
  latestRevocation,
  modeOf,
  openRoot,
  principalScope,
  type RootRow,
  readImportedRootFile,
  restoreModeTrust,
  rootRequired,
  setModeTrust,
  writableModeOf,
} from "./trust.service.ts";

function rootView(row: RootRow) {
  return {
    id: row.id,
    publicKey: row.publicKey,
    status: row.status,
    custody: row.custody,
    backupDownloadedAt: row.backupDownloadedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function trustView(db: Db, scope: TenantScope) {
  const mode = await modeOf(db, scope, "none");
  const root = await currentRoot(db, scope, mode);
  const revocation = root ? await latestRevocation(db, scope, root.id) : null;
  return {
    productId: scope.productId,
    mode: scope.mode,
    trustMode: mode.trustMode,
    root: root ? rootView(root) : null,
    activeKid: mode.activeIssuerKid,
    revocationSeq: revocation?.seq ?? null,
  };
}

export async function publicRootOf(db: Db, scope: TenantScope) {
  const root = await currentRoot(db, scope, await modeOf(db, scope, "none"));
  return root ? { publicKey: root.publicKey, kid: await rootKidOf(root.publicKey), status: root.status } : null;
}

export async function activePublicKeys(db: Db, scope: TenantScope): Promise<string[]> {
  const mode = await modeOf(db, scope, "none");
  return publicKeysOldestFirst(await activeRoots(db, scope, mode));
}

export async function getPublicKeys(deps: Deps, principal: Principal, productId: string) {
  const product = await ownedProduct(deps.db, principal, productId);
  const scope = { vendorId: principal.vendorId, productId: product.id };
  return {
    productId: product.id,
    test: await publicRootOf(deps.db, { ...scope, mode: "test" }),
    live: await publicRootOf(deps.db, { ...scope, mode: "live" }),
  };
}

export async function getTrust(deps: Deps, principal: Principal, productId: string, mode: Mode) {
  return trustView(deps.db, principalScope(principal, productId, mode));
}

export async function createRoot(deps: Deps, principal: Principal, productId: string, mode: Mode) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    await writableModeOf(deps, tx, scope);
    await createModeTrust(deps, tx, actorOf(principal), scope);
  });
  return trustView(deps.db, scope);
}

async function certifiedSubs(db: Db, scope: TenantScope, root: RootRow) {
  return [...new Set([...root.certifiedSubs, ...(await certifiedKids(db, scope, root.id))])];
}

export async function downloadRootBackup(deps: Deps, principal: Principal, productId: string, mode: Mode) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  const file = await deps.db.transaction(async (tx) => {
    const root = await openRoot(deps, tx, scope, await modeOf(tx, scope, "update"));
    const { privateKey } = root;
    if (privateKey === null) {
      throw rootRequired();
    }
    const now = deps.now();
    await tx.update(roots).set({ backupDownloadedAt: now }).where(eq(roots.id, root.row.id));
    await recordEvent(tx, actorOf(principal), {
      action: "root.backup_downloaded",
      ...eventOf(scope, now),
      data: { rootId: root.row.id, kid: root.signer.kid },
    });
    const subs = await certifiedSubs(tx, scope, root.row);
    return rootFileOf({
      vendor: scope.vendorId,
      product: scope.productId,
      root: { kid: root.signer.kid, mode: testOrLive(scope.mode), publicKey: root.row.publicKey, privateKey },
      revocation: (await latestRevocation(tx, scope, root.row.id))?.token ?? null,
      subs,
      subKeys: await issuerThumbprintsOf(tx, scope, subs),
    });
  });
  const [product] = await deps.db
    .select({ slug: products.slug })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  return { fileName: `${product?.slug ?? scope.productId}-${scope.mode}-root.mkroot`, file };
}

export async function importRoot(
  deps: Deps,
  principal: Principal,
  productId: string,
  mode: Mode,
  input: { file: unknown },
) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    await writableModeOf(deps, tx, scope);
    const file = await readImportedRootFile(input.file);
    await restoreModeTrust(deps, tx, actorOf(principal), { scope, file, certifyIssuer: false });
  });
  return trustView(deps.db, scope);
}

export async function moveRootToChain(
  deps: Deps,
  principal: Principal,
  productId: string,
  mode: LiveOrTest,
  input: { file: unknown },
) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    const root = await openRoot(deps, tx, scope, await modeOf(tx, scope, "update"));
    const file = await readImportedRootFile(input.file);
    if (file.product !== scope.productId || file.mode !== scope.mode) {
      throw invalidRootFile("scope");
    }
    if (file.publicKey !== root.row.publicKey) {
      throw invalidRootFile("otherRoot");
    }
    if ((await activeRoots(tx, scope, await modeOf(tx, scope, "none"))).length > 1) {
      throw new AppError(
        "invalid_request",
        defineMessage("finish the rotation of the root before moving this mode to the root app"),
      );
    }
    const revocation = (await latestRevocation(tx, scope, root.row.id))?.token ?? null;
    const held = new Set(file.subs);
    const subs = await certifiedSubs(tx, scope, root.row);
    if (file.revocation !== revocation || subs.some((sub) => !held.has(sub))) {
      throw invalidRootFile("stale");
    }
    const now = deps.now();
    await tx
      .update(roots)
      .set({ custody: "root_app", privateKeyEnc: null })
      .where(and(eq(roots.id, root.row.id), eq(roots.vendorId, scope.vendorId)));
    await setModeTrust(tx, scope, { trustMode: "chain" });
    await recordEvent(tx, actorOf(principal), {
      action: "root.custody_moved",
      ...eventOf(scope, now),
      data: { rootId: root.row.id, kid: root.signer.kid, custody: "root_app" },
    });
  });
  return trustView(deps.db, scope);
}

export async function markRootCompromised(deps: Deps, principal: Principal, productId: string, mode: Mode) {
  const scope = principalScope(principal, productId, mode);
  await assertOwnerProof(deps, principal);
  const rootId = await deps.db.transaction(async (tx) => {
    const modeRow = await writableModeOf(deps, tx, scope);
    if (!modeRow.rootId) {
      throw rootRequired();
    }
    const now = deps.now();
    await setModeTrust(tx, scope, { rootId: null, activeIssuerKid: null });
    await tx
      .update(roots)
      .set({ status: "compromised", privateKeyEnc: null })
      .where(and(eq(roots.id, modeRow.rootId), eq(roots.vendorId, scope.vendorId)));
    await tx
      .update(issuerKeys)
      .set({ status: "retired" })
      .where(and(keysOf(scope), ne(issuerKeys.status, "retired")));
    await recordEvent(tx, actorOf(principal), {
      action: "root.marked_compromised",
      ...eventOf(scope, now),
      data: { rootId: modeRow.rootId },
    });
    return modeRow.rootId;
  });
  return { ...(await trustView(deps.db, scope)), compromisedRootId: rootId };
}

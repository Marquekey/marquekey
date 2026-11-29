import type { Mode } from "@marquekey/contracts/primitives";
import { productModes } from "@marquekey/db/products";
import { issuerCertificates, issuerKeys, revocationLists, revokedIssuers, roots } from "@marquekey/db/trust";
import { publicKeyToJwk, type SigningKey } from "@marquekey/format/sign";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import {
  decodeRootPublicKey,
  keyThumbprintOf,
  newRootKey,
  type RootFile,
  type RootSigner,
  RootSigningError,
  readRevocationList,
  readRootFile,
  rootKidOf,
  rootSignerOf,
  signingKeyOf,
} from "@marquekey/root-signing";
import { and, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import { kmsSigningKey } from "../enterprise/kms/kms.signer.ts";
import {
  type Actor,
  type Deps,
  type Principal,
  type RowLock,
  scopeOf,
  type TenantScope,
  type Tx,
} from "../infra/context.ts";
import { SecretUnavailableError } from "../infra/crypto.ts";
import { assertEnvironmentOpen } from "../infra/environments.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { certifyNewIssuer } from "./trust.certificates.ts";
import { applyRevocationList } from "./trust.revocations.ts";

export type Db = Deps["db"];
export type ModeRow = typeof productModes.$inferSelect;
export type KeyRow = typeof issuerKeys.$inferSelect;
export type CertificateRow = typeof issuerCertificates.$inferSelect;
export type RootRow = typeof roots.$inferSelect;

export interface OpenRoot {
  row: RootRow;
  signer: RootSigner;
  privateKey: string | null;
}

export const certificateCeilingSchema = z.object({
  cap: z.array(z.string()),
  features: z.array(z.string()),
  limits: z.record(z.string(), z.number().int().nonnegative()),
  mdl: z.number().int().positive(),
  mac: z.number().int().nonnegative(),
  grace: z.number().int().nonnegative(),
});

export type CertificateCeiling = z.infer<typeof certificateCeilingSchema>;

export function rootAad(scope: TenantScope, rootId: string): string {
  return `roots:${scope.vendorId}:${scope.productId}:${scope.mode}:${rootId}`;
}

export function issuerKeyAad(scope: TenantScope, kid: string): string {
  return `issuer_keys:${scope.vendorId}:${scope.productId}:${scope.mode}:${kid}`;
}

export function resellerIssuerAad(scope: TenantScope, kid: string): string {
  return `reseller_issuers:${scope.vendorId}:${scope.productId}:${scope.mode}:${kid}`;
}

export function distributionIssuerAad(scope: TenantScope, kid: string): string {
  return `distribution_issuers:${scope.vendorId}:${scope.productId}:${scope.mode}:${kid}`;
}

export function issuerUnavailable() {
  return new AppError(
    "issuer_unavailable",
    defineMessage("the keys of this mode cannot be opened; check the key encryption key of the server"),
  );
}

export async function assertSigningActive(db: Db) {
  if (await isSigningPaused(db)) {
    throw new AppError("issuer_unavailable", defineMessage("signing is paused until the restored chain is reviewed"));
  }
}

function issuerNotFound() {
  return new AppError("not_found", defineMessage("issuer key not found"));
}

export function rootRequired() {
  return new AppError("root_required", defineMessage("this mode has no root on the server to sign with"));
}

export const ROOT_FILE_ERRORS = {
  shape: defineMessage("the root file cannot be imported: it is not a root backup"),
  keys: defineMessage("the root file cannot be imported: its keys do not match"),
  edited: defineMessage("the root file cannot be imported: it was edited after its root signed it"),
  scope: defineMessage("the root file cannot be imported: it belongs to another product or mode"),
  keyInUse: defineMessage(
    "the root file cannot be imported: its key belongs to another root, or was marked as compromised",
  ),
  revocation: defineMessage("the root file cannot be imported: its revocation list is not signed by its root"),
  chain: defineMessage("the root file cannot be imported: this mode signs with the root app"),
  mixed: defineMessage(
    "the root files cannot be imported together: they belong to different products or repeat a mode",
  ),
  otherRoot: defineMessage("the root file is of another root: use the backup of the current root of this mode"),
  stale: defineMessage(
    "the root file is older than the root on the server: download a new backup and import it in the root app",
  ),
} as const;

export function invalidRootFile(cause: keyof typeof ROOT_FILE_ERRORS) {
  return new AppError("invalid_root_file", ROOT_FILE_ERRORS[cause]);
}

export async function readImportedRootFile(value: unknown): Promise<RootFile> {
  try {
    return (await readRootFile(value)).file;
  } catch (error) {
    throw invalidRootFile(error instanceof RootSigningError && error.problem ? error.problem : "shape");
  }
}

export function eventOf(scope: TenantScope, at: Date) {
  return { vendorId: scope.vendorId, productId: scope.productId, mode: scope.mode, at };
}

export function principalScope(principal: Principal, productId: string, mode: Mode): TenantScope {
  if (principal.mode !== mode) {
    throw new AppError("mode_mismatch", defineMessage("switch the dashboard to {mode} mode to manage its root"), {
      mode,
    });
  }
  return { vendorId: principal.vendorId, productId, mode };
}

function modeWhere(scope: TenantScope) {
  return and(
    eq(productModes.vendorId, scope.vendorId),
    eq(productModes.productId, scope.productId),
    eq(productModes.mode, scope.mode),
  );
}

export function keysOf(scope: TenantScope) {
  return and(
    eq(issuerKeys.vendorId, scope.vendorId),
    eq(issuerKeys.productId, scope.productId),
    eq(issuerKeys.mode, scope.mode),
  );
}

export async function issuerThumbprintsOf(
  db: Db,
  scope: TenantScope,
  kids: readonly string[],
): Promise<Map<string, string>> {
  if (kids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ kid: issuerKeys.kid, publicKey: issuerKeys.publicKey })
    .from(issuerKeys)
    .where(and(keysOf(scope), inArray(issuerKeys.kid, [...kids]), ne(issuerKeys.status, "retired")));
  return new Map(
    await Promise.all(
      rows.map(async (row): Promise<[string, string]> => [row.kid, await keyThumbprintOf(row.publicKey)]),
    ),
  );
}

export async function certifiedKids(db: Db, scope: TenantScope, rootId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ kid: issuerCertificates.kid })
    .from(issuerCertificates)
    .where(
      and(
        eq(issuerCertificates.vendorId, scope.vendorId),
        eq(issuerCertificates.productId, scope.productId),
        eq(issuerCertificates.mode, scope.mode),
        eq(issuerCertificates.rootId, rootId),
      ),
    );
  return rows.map((row) => row.kid);
}

export function revokedOf(scope: TenantScope) {
  return and(
    eq(revokedIssuers.vendorId, scope.vendorId),
    eq(revokedIssuers.productId, scope.productId),
    eq(revokedIssuers.mode, scope.mode),
  );
}

export function certificatesOf(scope: TenantScope, kid: string) {
  return and(
    eq(issuerCertificates.vendorId, scope.vendorId),
    eq(issuerCertificates.productId, scope.productId),
    eq(issuerCertificates.mode, scope.mode),
    eq(issuerCertificates.kid, kid),
  );
}

export async function modeOf(db: Db, scope: TenantScope, lock: RowLock): Promise<ModeRow> {
  const query = db.select().from(productModes).where(modeWhere(scope));
  const [row] = lock === "none" ? await query : await query.for(lock);
  if (!row) {
    throw notFound("product");
  }
  return row;
}

export async function writableModeOf(deps: Deps, tx: Tx, scope: TenantScope): Promise<ModeRow> {
  const mode = await modeOf(tx, scope, "update");
  await assertEnvironmentOpen(deps, tx, scope);
  return mode;
}

export async function setModeTrust(
  tx: Tx,
  scope: TenantScope,
  changes: Partial<Pick<ModeRow, "rootId" | "activeIssuerKid" | "trustMode" | "packageGeneratedAt">>,
) {
  await tx.update(productModes).set(changes).where(modeWhere(scope));
}

export async function sealFor(deps: Deps, tx: Tx, vendorId: string, plaintext: string, aad: string) {
  try {
    return await deps.secrets.seal(tx, { vendorId }, plaintext, aad);
  } catch (error) {
    throw error instanceof SecretUnavailableError ? issuerUnavailable() : error;
  }
}

async function openSealed(deps: Deps, db: Db, vendorId: string, sealed: string, aad: string) {
  try {
    return await deps.secrets.open(db, { vendorId }, sealed, aad);
  } catch (error) {
    throw error instanceof SecretUnavailableError ? issuerUnavailable() : error;
  }
}

export async function currentRoot(db: Db, scope: TenantScope, mode: ModeRow): Promise<RootRow | null> {
  if (!mode.rootId) {
    return null;
  }
  const [row] = await db
    .select()
    .from(roots)
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        eq(roots.id, mode.rootId),
      ),
    );
  return row ?? null;
}

export async function openRoot(deps: Deps, tx: Tx, scope: TenantScope, mode: ModeRow): Promise<OpenRoot> {
  const row = await currentRoot(tx, scope, mode);
  if (row?.status !== "active") {
    throw rootRequired();
  }
  return openRootRow(deps, tx, scope, row);
}

export function signsOnServer(row: Pick<RootRow, "custody">): boolean {
  return row.custody === "server" || row.custody === "kms";
}

export async function openRootRow(deps: Deps, tx: Tx, scope: TenantScope, row: RootRow): Promise<OpenRoot> {
  if (row.custody === "kms" && row.kmsKeyId) {
    const { mode } = decodeRootPublicKey(row.publicKey);
    const signingKey = await kmsSigningKey(deps, tx, scope.vendorId, row.kmsKeyId);
    return {
      row,
      signer: { kid: await rootKidOf(row.publicKey), mode, publicKey: row.publicKey, signingKey },
      privateKey: null,
    };
  }
  if (row.custody !== "server" || !row.privateKeyEnc) {
    throw rootRequired();
  }
  const privateKey = await openSealed(deps, tx, scope.vendorId, row.privateKeyEnc, rootAad(scope, row.id));
  try {
    return { row, signer: await rootSignerOf({ publicKey: row.publicKey, privateKey }), privateKey };
  } catch {
    throw issuerUnavailable();
  }
}

export function issuerJwk(key: Pick<KeyRow, "publicKey">) {
  return publicKeyToJwk(new Uint8Array(Buffer.from(key.publicKey, "base64url")));
}

export async function sealedSigningKey(
  deps: Deps,
  db: Db,
  vendorId: string,
  key: { publicKey: string; privateKeyEnc: string | null; kmsKeyId: string | null },
  aad: string,
): Promise<SigningKey> {
  if (key.kmsKeyId) {
    return kmsSigningKey(deps, db, vendorId, key.kmsKeyId);
  }
  if (!key.privateKeyEnc) {
    throw issuerUnavailable();
  }
  const privateKey = await openSealed(deps, db, vendorId, key.privateKeyEnc, aad);
  try {
    return await signingKeyOf(issuerJwk(key), privateKey);
  } catch {
    throw issuerUnavailable();
  }
}

export function issuerSigningKey(deps: Deps, db: Db, scope: TenantScope, key: KeyRow): Promise<SigningKey> {
  return sealedSigningKey(deps, db, scope.vendorId, key, issuerKeyAad(scope, key.kid));
}

export async function keyOf(db: Db, principal: Principal, kid: string): Promise<KeyRow> {
  const [row] = await db
    .select()
    .from(issuerKeys)
    .where(
      and(eq(issuerKeys.vendorId, principal.vendorId), eq(issuerKeys.mode, principal.mode), eq(issuerKeys.kid, kid)),
    );
  if (!row) {
    throw issuerNotFound();
  }
  return row;
}

export function keyScope(key: KeyRow): TenantScope {
  return scopeOf(key);
}

export async function latestRevocation(db: Db, scope: TenantScope, rootId: string) {
  const [row] = await db
    .select({ seq: revocationLists.seq, token: revocationLists.token })
    .from(revocationLists)
    .where(
      and(
        eq(revocationLists.vendorId, scope.vendorId),
        eq(revocationLists.productId, scope.productId),
        eq(revocationLists.mode, scope.mode),
        eq(revocationLists.rootId, rootId),
      ),
    )
    .orderBy(desc(revocationLists.seq))
    .limit(1);
  return row ?? null;
}

export async function newServerRoot(deps: Deps, tx: Tx, scope: TenantScope, rootId: string) {
  const key = await newRootKey(testOrLive(scope.mode));
  return {
    key: { kid: key.kid, publicKey: key.publicKey },
    values: {
      publicKey: key.publicKey,
      custody: "server" as const,
      privateKeyEnc: await sealFor(deps, tx, scope.vendorId, key.privateKey, rootAad(scope, rootId)),
    },
  };
}

export async function createModeTrust(deps: Deps, tx: Tx, actor: Actor, scope: TenantScope) {
  await assertSigningActive(tx);
  const mode = await modeOf(tx, scope, "update");
  if (mode.rootId) {
    throw new AppError("root_exists", defineMessage("the {mode} mode of this product already has a root"), {
      mode: scope.mode,
    });
  }
  const now = deps.now();
  const rootId = newId("root_", now);
  const { key, values } = await newServerRoot(deps, tx, scope, rootId);
  await tx.insert(roots).values({ id: rootId, ...scope, ...values, status: "active", createdAt: now });
  await setModeTrust(tx, scope, { rootId, trustMode: "simple" });
  await recordEvent(tx, actor, {
    action: "root.created",
    ...eventOf(scope, now),
    data: { rootId, kid: key.kid, publicKey: key.publicKey },
  });
  await certifyNewIssuer(deps, tx, actor, scope, await openRoot(deps, tx, scope, { ...mode, rootId }));
  return rootId;
}

async function assertUnusedKey(tx: Tx, file: RootFile, current: RootRow | null) {
  const kid = await rootKidOf(file.publicKey);
  const [other] = await tx
    .select({ id: roots.id })
    .from(roots)
    .where(and(eq(roots.kid, kid), current ? ne(roots.id, current.id) : sql`true`));
  if (other || (current && current.publicKey !== file.publicKey)) {
    throw invalidRootFile("keyInUse");
  }
}

async function storeImportedRoot(deps: Deps, tx: Tx, scope: TenantScope, file: RootFile, current: RootRow | null) {
  const now = deps.now();
  const rootId = current?.id ?? newId("root_", now);
  const privateKeyEnc = await sealFor(deps, tx, scope.vendorId, file.privateKey, rootAad(scope, rootId));
  const subs = [...new Set([...(current?.certifiedSubs ?? []), ...file.subs])].sort();
  try {
    if (current) {
      await tx
        .update(roots)
        .set({ custody: "server", privateKeyEnc, kmsKeyId: null, status: "active", certifiedSubs: subs })
        .where(eq(roots.id, current.id));
      return { ...current, privateKeyEnc, certifiedSubs: subs };
    }
    const [inserted] = await tx
      .insert(roots)
      .values({
        id: rootId,
        ...scope,
        publicKey: file.publicKey,
        status: "active",
        custody: "server",
        privateKeyEnc,
        certifiedSubs: subs,
        createdAt: now,
      })
      .returning();
    return inserted as RootRow;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw invalidRootFile("keyInUse");
    }
    throw error;
  }
}

export async function restoreModeTrust(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  input: { scope: TenantScope; file: RootFile; certifyIssuer: boolean },
) {
  const { scope, file } = input;
  await assertSigningActive(tx);
  const mode = await modeOf(tx, scope, "update");
  if (mode.trustMode === "chain") {
    throw invalidRootFile("chain");
  }
  if (file.product !== scope.productId || file.mode !== testOrLive(scope.mode)) {
    throw invalidRootFile("scope");
  }
  const current = await currentRoot(tx, scope, mode);
  await assertUnusedKey(tx, file, current);
  const root = await storeImportedRoot(deps, tx, scope, file, current);
  await setModeTrust(tx, scope, { rootId: root.id, trustMode: "simple" });
  if (file.revocation) {
    const list = await readRevocationList(file.revocation, {
      product: scope.productId,
      mode: testOrLive(scope.mode),
      publicKey: file.publicKey,
    }).catch(() => {
      throw invalidRootFile("revocation");
    });
    await applyRevocationList(deps, tx, actor, {
      scope,
      mode: { ...mode, rootId: root.id },
      root,
      token: file.revocation,
      list,
      stale: "ignore",
    });
  }
  await recordEvent(tx, actor, {
    action: "root.imported",
    ...eventOf(scope, deps.now()),
    data: { rootId: root.id, kid: file.kid },
  });
  if (input.certifyIssuer) {
    await certifyNewIssuer(deps, tx, actor, scope, await openRoot(deps, tx, scope, { ...mode, rootId: root.id }));
  }
  return root;
}

export interface PackageRoot {
  publicKey: string;
  revocation: string | null;
  status?: "active" | "retired" | undefined;
  minVersion?: string | null | undefined;
  certificatesUntil?: string | null | undefined;
}

export function packageInvalid(message: ApiMessage) {
  return new AppError("package_invalid", message);
}

async function readPackageRevocation(scope: TenantScope, root: PackageRoot) {
  if (root.revocation === null) {
    return null;
  }
  return readRevocationList(root.revocation, {
    product: scope.productId,
    mode: testOrLive(scope.mode),
    publicKey: root.publicKey,
  }).catch(() => {
    throw packageInvalid(defineMessage("the revocation list of the package is not signed by its root"));
  });
}

function assertPackageRootKey(scope: TenantScope, publicKey: string) {
  let mode: string;
  try {
    mode = decodeRootPublicKey(publicKey).mode;
  } catch {
    throw packageInvalid(defineMessage("the package holds a root key that cannot be read"));
  }
  if (mode !== testOrLive(scope.mode)) {
    throw packageInvalid(defineMessage("the package holds a root of another mode"));
  }
}

async function storePackageRoot(deps: Deps, tx: Tx, scope: TenantScope, root: PackageRoot, status: RootRow["status"]) {
  const { publicKey } = root;
  const stored = {
    status,
    minVersion: root.minVersion ?? null,
    certificatesUntil: root.certificatesUntil ? new Date(root.certificatesUntil) : null,
  };
  const [known] = await tx
    .select()
    .from(roots)
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        eq(roots.publicKey, publicKey),
      ),
    );
  if (known?.status === "compromised") {
    throw packageInvalid(defineMessage("the package holds a root marked as compromised on this server"));
  }
  if (known) {
    const [updated] = await tx.update(roots).set(stored).where(eq(roots.id, known.id)).returning();
    return updated as RootRow;
  }
  try {
    const [inserted] = await tx
      .insert(roots)
      .values({
        id: newId("root_", deps.now()),
        ...scope,
        publicKey,
        ...stored,
        custody: "root_app",
        createdAt: deps.now(),
      })
      .returning();
    return inserted as RootRow;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw packageInvalid(defineMessage("the key of this root already belongs to another product on this server"));
    }
    throw error;
  }
}

async function applyPackageRevocation(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  input: { scope: TenantScope; root: RootRow; token: string | null },
) {
  const { scope, root, token } = input;
  const list = await readPackageRevocation(scope, { publicKey: root.publicKey, revocation: token });
  if (token === null || list === null) {
    return;
  }
  await applyRevocationList(deps, tx, actor, {
    scope,
    mode: await modeOf(tx, scope, "update"),
    root,
    token,
    list,
    stale: "ignore",
    origin: "package",
  });
}

export async function assertPackageRoots(scope: TenantScope, packageRoots: readonly PackageRoot[]) {
  for (const root of packageRoots) {
    assertPackageRootKey(scope, root.publicKey);
    await readPackageRevocation(scope, root);
  }
}

export async function installPackageRoots(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  input: { scope: TenantScope; roots: readonly PackageRoot[]; generatedAt: Date },
) {
  const { scope, generatedAt } = input;
  const [current, ...others] = input.roots;
  if (!current) {
    throw packageInvalid(defineMessage("the package holds no root"));
  }
  const stillActive = [current, ...others.filter((root) => root.status === "active")].map((root) => root.publicKey);
  await tx
    .update(roots)
    .set({ status: "retired" })
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        eq(roots.status, "active"),
        notInArray(roots.publicKey, stillActive),
      ),
    );
  const stored = await storePackageRoot(deps, tx, scope, current, "active");
  await setModeTrust(tx, scope, { rootId: stored.id, trustMode: "chain", packageGeneratedAt: generatedAt });
  await applyPackageRevocation(deps, tx, actor, { scope, root: stored, token: current.revocation });
  for (const other of others) {
    const root = await storePackageRoot(deps, tx, scope, other, other.status ?? "retired");
    await applyPackageRevocation(deps, tx, actor, { scope, root, token: other.revocation });
  }
  await recordEvent(tx, actor, {
    action: "root.imported",
    ...eventOf(scope, deps.now()),
    data: { rootId: stored.id, kid: await rootKidOf(stored.publicKey) },
  });
}

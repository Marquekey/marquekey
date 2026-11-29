import { distributionBrands, distributionBrandVersions } from "@marquekey/db/enterprise/distribution";
import { roots } from "@marquekey/db/trust";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import {
  decodeRootPublicKey,
  encodeRootPublicKey,
  readCertificate,
  readDistributionCertificate,
  rootKidOf,
} from "@marquekey/root-signing";
import { and, eq, gt, lt } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import {
  type Actor,
  actorOf,
  type Deps,
  type Principal,
  scopeOf,
  type TenantScope,
  type Tx,
} from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { ownedProduct } from "../../infra/products.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { currentCertificate, recordInstalled, storeCertificate } from "../../trust/trust.certificates.ts";
import {
  activeDistributionRows,
  activeResellerRows,
  activeRoots,
  certificatesUntilOf,
  claimsOfCertificate,
  publicKeysOldestFirst,
  reissueWithRoot,
  swapDistributionCertificate,
  swapResellerCertificate,
} from "../../trust/trust.multiroot.ts";
import {
  assertSigningActive,
  certifiedKids,
  type Db,
  eventOf,
  issuerJwk,
  type ModeRow,
  modeOf,
  newServerRoot,
  type RootRow,
  setModeTrust,
  signsOnServer,
  writableModeOf,
} from "../../trust/trust.service.ts";
import { claimKmsKey } from "../kms/kms.signer.ts";
import { adoptionOf, adoptionSettings } from "./trust.adoption.ts";

interface IssuerTarget {
  kind: "vendor" | "reseller" | "distribution";
  kid: string;
  publicKey: string;
  token: string;
}

export interface RootInput {
  publicKey?: string | undefined;
  minVersion?: string | undefined;
  kmsKeyId?: string | undefined;
}

function rotationScope(principal: Principal, productId: string): TenantScope {
  return scopeOf({ vendorId: principal.vendorId, productId, mode: principal.mode });
}

function rootsNotManagedHere() {
  return new AppError(
    "invalid_request",
    defineMessage("the roots of an imported product come from the package of its vendor"),
  );
}

async function assertRotatable(deps: Deps, tx: Tx, scope: TenantScope) {
  const mode = await writableModeOf(deps, tx, scope);
  if (mode.packageGeneratedAt !== null) {
    throw rootsNotManagedHere();
  }
  return mode;
}

function rootView(row: RootRow, mode: ModeRow) {
  return {
    id: row.id,
    publicKey: row.publicKey,
    status: row.status,
    custody: row.custody,
    minVersion: row.minVersion,
    isCurrent: row.id === mode.rootId,
    promotedAt: row.promotedAt?.toISOString() ?? null,
    certificatesUntil: row.certificatesUntil?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function rootsOfScope(db: Db, scope: TenantScope) {
  return db
    .select()
    .from(roots)
    .where(and(eq(roots.vendorId, scope.vendorId), eq(roots.productId, scope.productId), eq(roots.mode, scope.mode)));
}

async function rootOf(db: Db, scope: TenantScope, rootId: string) {
  const [row] = (await rootsOfScope(db, scope)).filter((root) => root.id === rootId);
  if (!row) {
    throw new AppError("not_found", defineMessage("root not found"));
  }
  return row;
}

async function issuerTargets(db: Db, scope: TenantScope, mode: ModeRow): Promise<IssuerTarget[]> {
  const targets: IssuerTarget[] = [];
  const kid = mode.activeIssuerKid;
  const vendor = kid ? await currentCertificate(db, scope, kid) : null;
  if (kid && vendor) {
    const { cnf } = claimsOfCertificate(vendor.token);
    targets.push({ kind: "vendor", kid, publicKey: cnf.jwk.pub, token: vendor.token });
  }
  for (const row of await activeResellerRows(db, scope)) {
    if (row.certificate) {
      targets.push({ kind: "reseller", kid: row.kid, publicKey: row.publicKey, token: row.certificate });
    }
  }
  for (const row of await activeDistributionRows(db, scope)) {
    if (row.certificate) {
      targets.push({ kind: "distribution", kid: row.kid, publicKey: row.publicKey, token: row.certificate });
    }
  }
  return targets;
}

async function brandsToResign(db: Db, scope: TenantScope, current: RootRow | undefined, now: Date) {
  if (!current?.promotedAt) {
    return 0;
  }
  const rows = await db
    .select({ id: distributionBrands.id })
    .from(distributionBrands)
    .innerJoin(
      distributionBrandVersions,
      and(
        eq(distributionBrandVersions.distributionBrandId, distributionBrands.id),
        eq(distributionBrandVersions.version, distributionBrands.currentVersion),
      ),
    )
    .where(
      and(
        eq(distributionBrands.vendorId, scope.vendorId),
        eq(distributionBrands.productId, scope.productId),
        eq(distributionBrands.mode, scope.mode),
        lt(distributionBrandVersions.signedAt, current.promotedAt),
        gt(distributionBrandVersions.exp, now),
      ),
    );
  return rows.length;
}

export async function listRoots(deps: Deps, principal: Principal, productId: string) {
  await ownedProduct(deps.db, principal, productId);
  const scope = rotationScope(principal, productId);
  const mode = await modeOf(deps.db, scope, "none");
  const rows = await rootsOfScope(deps.db, scope);
  const order = await activeRoots(deps.db, scope, mode);
  const targets = await issuerTargets(deps.db, scope, mode);
  return {
    trustMode: mode.trustMode,
    isImported: mode.packageGeneratedAt !== null,
    data: [...order, ...rows.filter((row) => row.status !== "active")].map((row) => rootView(row, mode)),
    publicKeys: publicKeysOldestFirst(order),
    issuers: targets.map(({ kind, kid }) => ({ kind, kid })),
    brandsToResign: await brandsToResign(
      deps.db,
      scope,
      rows.find((row) => row.id === mode.rootId),
      deps.now(),
    ),
  };
}

export async function rootAdoption(deps: Deps, principal: Principal, productId: string) {
  await ownedProduct(deps.db, principal, productId);
  const scope = rotationScope(principal, productId);
  const settings = await adoptionSettings(deps.db, scope.vendorId);
  const mode = await modeOf(deps.db, scope, "none");
  const pending = (await activeRoots(deps.db, scope, mode)).filter((row) => row.minVersion !== null);
  return {
    ...settings,
    roots: await Promise.all(pending.map((row) => adoptionOf(deps, deps.db, scope, row, settings))),
  };
}

function invalidPublicKey() {
  return new AppError(
    "invalid_request",
    defineMessage("publicKey: paste the public key of the root of this mode"),
    {},
    { setting: "publicKey" },
  );
}

function chainKey(publicKey: string | undefined, scope: TenantScope): string {
  if (publicKey === undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("publicKey: this mode signs in the root app; create the root there and paste its public key"),
      {},
      { setting: "publicKey" },
    );
  }
  let mode: string;
  try {
    mode = decodeRootPublicKey(publicKey).mode;
  } catch {
    throw invalidPublicKey();
  }
  if (mode !== testOrLive(scope.mode)) {
    throw invalidPublicKey();
  }
  return publicKey;
}

async function newRootValues(deps: Deps, tx: Tx, scope: TenantScope, mode: ModeRow, input: RootInput, rootId: string) {
  if (mode.trustMode === "chain") {
    if (input.kmsKeyId !== undefined) {
      throw new AppError("invalid_request", defineMessage("kmsKeyId: this mode signs in the root app"));
    }
    return { publicKey: chainKey(input.publicKey, scope), custody: "root_app" as const };
  }
  if (input.publicKey !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("publicKey: this mode creates its roots on the server"),
      {},
      { setting: "publicKey" },
    );
  }
  if (input.kmsKeyId !== undefined) {
    const key = await claimKmsKey(deps, tx, { vendorId: scope.vendorId, id: input.kmsKeyId, purpose: "root" });
    return {
      publicKey: encodeRootPublicKey(testOrLive(scope.mode), issuerJwk(key)),
      custody: "kms" as const,
      kmsKeyId: key.id,
    };
  }
  return (await newServerRoot(deps, tx, scope, rootId)).values;
}

export async function addRoot(deps: Deps, principal: Principal, productId: string, input: RootInput) {
  await assertOwnerProof(deps, principal);
  await ownedProduct(deps.db, principal, productId);
  if (input.kmsKeyId !== undefined) {
    await assertCapabilityEnabled(deps, "trust.rotation", principal.vendorId);
  }
  const scope = rotationScope(principal, productId);
  return deps.db.transaction(async (tx) => {
    await assertSigningActive(tx);
    const mode = await assertRotatable(deps, tx, scope);
    if ((await activeRoots(tx, scope, mode)).length >= FORMAT_LIMITS.roots) {
      throw new AppError("root_limit_reached", defineMessage("this mode already has {max} active roots"), {
        max: FORMAT_LIMITS.roots,
      });
    }
    const now = deps.now();
    const rootId = newId("root_", now);
    const values = await newRootValues(deps, tx, scope, mode, input, rootId);
    const row = await tx
      .insert(roots)
      .values({
        id: rootId,
        ...scope,
        ...values,
        status: "active",
        minVersion: input.minVersion ?? null,
        createdAt: now,
      })
      .returning()
      .catch((error: unknown) => {
        throw isUniqueViolation(error)
          ? new AppError(
              "invalid_request",
              defineMessage("publicKey: this key already belongs to a root"),
              {},
              { setting: "publicKey" },
            )
          : error;
      });
    await recordEvent(tx, actorOf(principal), {
      action: "root.added",
      ...eventOf(scope, now),
      data: { rootId, kid: await rootKidOf(values.publicKey), custody: values.custody },
    });
    return rootView(row[0] as RootRow, mode);
  });
}

export async function updateRoot(
  deps: Deps,
  principal: Principal,
  productId: string,
  rootId: string,
  input: { minVersion: string },
) {
  await assertOwnerProof(deps, principal);
  await ownedProduct(deps.db, principal, productId);
  const scope = rotationScope(principal, productId);
  return deps.db.transaction(async (tx) => {
    const mode = await assertRotatable(deps, tx, scope);
    const root = await rootOf(tx, scope, rootId);
    const isFirstRoot = root.promotedAt === null && (await certifiedKids(tx, scope, root.id)).length > 0;
    if (root.status !== "active" || isFirstRoot) {
      throw new AppError(
        "invalid_request",
        defineMessage("only a root added for a rotation declares the version that carries it"),
      );
    }
    await tx.update(roots).set({ minVersion: input.minVersion }).where(eq(roots.id, root.id));
    return rootView({ ...root, minVersion: input.minVersion }, mode);
  });
}

async function assertAdopted(deps: Deps, db: Db, scope: TenantScope, root: RootRow, force: boolean) {
  if (force) {
    return;
  }
  const settings = await adoptionSettings(db, scope.vendorId);
  const adoption = await adoptionOf(deps, db, scope, root, settings);
  if (!adoption.isReached) {
    throw new AppError(
      "root_adoption_low",
      defineMessage("{percent}% of the activations run the version that carries the root; {target}% are needed"),
      { percent: adoption.percent, target: settings.targetPercent },
    );
  }
}

function missingCertificates(kids: readonly string[]) {
  return new AppError(
    "certificate_missing",
    defineMessage("sign these issuers with the new root in the root app and send their certificates: {kids}"),
    { kids: kids.join(", ") },
  );
}

function invalidCertificate(kid: string) {
  return new AppError(
    "invalid_certificate",
    defineMessage("the certificate of {kid} is not signed by this root for that issuer"),
    { kid },
  );
}

async function providedCertificate(deps: Deps, scope: TenantScope, root: RootRow, target: IssuerTarget, token: string) {
  const expected = { product: scope.productId, publicKey: root.publicKey };
  const read =
    target.kind === "distribution"
      ? readDistributionCertificate(token, expected)
      : readCertificate(token, { ...expected, now: numericDate(deps.now()) });
  const claims = await read.catch(() => {
    throw invalidCertificate(target.kid);
  });
  if (claims.sub !== target.kid || claims.cnf.jwk.pub !== target.publicKey) {
    throw invalidCertificate(target.kid);
  }
  return { token, claims };
}

async function certificatesFor(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { root: RootRow; targets: readonly IssuerTarget[]; certificates: ReadonlyMap<string, string> },
) {
  const { root, targets, certificates } = input;
  if (signsOnServer(root)) {
    const reissued = await reissueWithRoot(deps, tx, scope, root, targets);
    return reissued.map(({ item, signed }) => ({ target: item, ...signed }));
  }
  const missing = targets.filter((target) => !certificates.has(target.kid)).map((target) => target.kid);
  if (missing.length > 0) {
    throw missingCertificates(missing);
  }
  const provided = [];
  for (const target of targets) {
    const token = certificates.get(target.kid) ?? "";
    provided.push({ target, ...(await providedCertificate(deps, scope, root, target, token)) });
  }
  return provided;
}

type SignedTarget = Awaited<ReturnType<typeof certificatesFor>>[number];

async function storeSigned(deps: Deps, tx: Tx, actor: Actor, scope: TenantScope, root: RootRow, item: SignedTarget) {
  const { target, token, claims } = item;
  const at = deps.now();
  const nbf = fromNumericDate(claims.nbf);
  const exp = fromNumericDate(claims.exp);
  if (target.kind === "vendor") {
    await storeCertificate(tx, scope, { kid: target.kid, rootId: root.id, token, claims, scheduled: false, at });
    await recordInstalled(tx, actor, scope, { kid: target.kid, claims, scheduled: false, at });
    return;
  }
  if (target.kind === "reseller") {
    const row = (await activeResellerRows(tx, scope)).find((issuer) => issuer.kid === target.kid);
    if (row) {
      await swapResellerCertificate(tx, scope, row, { rootId: root.id, token, nbf, exp, cap: claims.cap, at });
    }
    return;
  }
  const row = (await activeDistributionRows(tx, scope)).find((issuer) => issuer.kid === target.kid);
  if (row) {
    await swapDistributionCertificate(tx, scope, row, { rootId: root.id, token, exp, at });
  }
}

export async function promoteRoot(
  deps: Deps,
  principal: Principal,
  productId: string,
  rootId: string,
  input: { force?: boolean | undefined; certificates?: readonly { kid: string; certificate: string }[] | undefined },
) {
  await assertOwnerProof(deps, principal);
  await ownedProduct(deps.db, principal, productId);
  const scope = rotationScope(principal, productId);
  const actor = actorOf(principal);
  return deps.db.transaction(async (tx) => {
    await assertSigningActive(tx);
    const mode = await assertRotatable(deps, tx, scope);
    const root = await rootOf(tx, scope, rootId);
    if (root.status !== "active" || root.id === mode.rootId) {
      throw new AppError(
        "invalid_request",
        defineMessage("only an active root that is not the current one is promoted"),
      );
    }
    if (root.minVersion === null) {
      throw new AppError("invalid_request", defineMessage("declare the version of the product that carries this root"));
    }
    await assertAdopted(deps, tx, scope, root, input.force === true);
    const targets = await issuerTargets(tx, scope, mode);
    if (!targets.some((target) => target.kind === "vendor")) {
      throw new AppError("certificate_missing", defineMessage("this mode has no active issuer to certify"));
    }
    const certificates = new Map((input.certificates ?? []).map((row) => [row.kid, row.certificate]));
    const signed = await certificatesFor(deps, tx, scope, { root, targets, certificates });
    const now = deps.now();
    for (const item of signed) {
      await storeSigned(deps, tx, actor, scope, root, item);
    }
    await tx.update(roots).set({ promotedAt: now }).where(eq(roots.id, root.id));
    await setModeTrust(tx, scope, { rootId: root.id });
    await recordEvent(tx, actor, {
      action: "root.promoted",
      ...eventOf(scope, now),
      data: {
        rootId: root.id,
        previousRootId: mode.rootId,
        minVersion: root.minVersion,
        forced: input.force === true,
        issuers: signed.map(({ target }) => target.kid),
      },
    });
    return rootView({ ...root, promotedAt: now }, { ...mode, rootId: root.id });
  });
}

export async function retireRoot(
  deps: Deps,
  principal: Principal,
  productId: string,
  rootId: string,
  input: { force?: boolean | undefined },
) {
  await assertOwnerProof(deps, principal);
  await ownedProduct(deps.db, principal, productId);
  const scope = rotationScope(principal, productId);
  return deps.db.transaction(async (tx) => {
    const mode = await assertRotatable(deps, tx, scope);
    const root = await rootOf(tx, scope, rootId);
    if (root.status !== "active") {
      throw new AppError("invalid_request", defineMessage("this root is not active"));
    }
    const active = await activeRoots(tx, scope, mode);
    if (active.length === 1 || root.id === mode.rootId) {
      throw new AppError(
        "root_last_active",
        defineMessage("promote another root before retiring the root that signs this mode"),
      );
    }
    const current = active.find((row) => row.id === mode.rootId);
    const isServing = (await certifiedKids(tx, scope, root.id)).length > 0;
    if (isServing && current) {
      await assertAdopted(deps, tx, scope, current, input.force === true);
    }
    const now = deps.now();
    const certificatesUntil = await certificatesUntilOf(tx, scope, root);
    await tx.update(roots).set({ status: "retired", certificatesUntil }).where(eq(roots.id, root.id));
    const brands = await brandsToResign(tx, scope, current, now);
    await recordEvent(tx, actorOf(principal), {
      action: "root.retired",
      ...eventOf(scope, now),
      data: { rootId: root.id, forced: input.force === true, brandsToResign: brands },
    });
    return { ...rootView({ ...root, status: "retired", certificatesUntil }, mode), brandsToResign: brands };
  });
}

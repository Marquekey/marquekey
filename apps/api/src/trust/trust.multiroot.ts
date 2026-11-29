import { distributionIssuerCertificates, distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuerCertificates, resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerCertificates, roots } from "@marquekey/db/trust";
import { ISSUER_TYP, issuerClaimsSchema } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { addSeconds, fromNumericDate, numericDate } from "@marquekey/platform/time";
import { type CertificatePolicy, reissueIssuerCertificate, rootKidOf } from "@marquekey/root-signing";
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import type { Deps, TenantScope, Tx } from "../infra/context.ts";
import type { ResellerIssuerRow } from "./trust.resellers.ts";
import {
  type CertificateRow,
  certifiedKids,
  type Db,
  type ModeRow,
  type OpenRoot,
  openRootRow,
  type RootRow,
  signsOnServer,
} from "./trust.service.ts";
import { versionReaches } from "./trust.versions.ts";

export const ROOT_MIN_VERSION_MAX = 64;

export interface RootCertificate {
  rootId: string;
  token: string;
  exp: Date;
}

type DistributionIssuerRow = typeof distributionIssuers.$inferSelect;

function rootsOf(scope: TenantScope) {
  return and(eq(roots.vendorId, scope.vendorId), eq(roots.productId, scope.productId), eq(roots.mode, scope.mode));
}

function byCurrentThenNewest(currentId: string | null) {
  return (a: RootRow, b: RootRow) => {
    if (a.id === currentId || b.id === currentId) {
      return a.id === currentId ? -1 : 1;
    }
    return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1);
  };
}

export async function activeRoots(db: Db, scope: TenantScope, mode: Pick<ModeRow, "rootId">): Promise<RootRow[]> {
  const rows = await db
    .select()
    .from(roots)
    .where(and(rootsOf(scope), eq(roots.status, "active")));
  return rows.sort(byCurrentThenNewest(mode.rootId));
}

export function publicKeysOldestFirst(rows: readonly RootRow[]): string[] {
  return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((row) => row.publicKey);
}

export async function revocationRoots(
  db: Db,
  scope: TenantScope,
  mode: Pick<ModeRow, "rootId">,
  now: Date,
): Promise<RootRow[]> {
  const rows = await db
    .select()
    .from(roots)
    .where(and(rootsOf(scope), inArray(roots.status, ["active", "retired"])));
  return rows
    .filter((row) => row.status === "active" || (row.certificatesUntil !== null && row.certificatesUntil >= now))
    .sort(byCurrentThenNewest(mode.rootId));
}

export function certificateForVersion<T extends RootCertificate>(
  order: readonly RootRow[],
  certificates: readonly T[],
  version: string | null | undefined,
  now: Date,
): T | null {
  const usable = order.flatMap((root) => {
    const certificate = certificates.find((row) => row.rootId === root.id && row.exp > now);
    return certificate ? [{ root, certificate }] : [];
  });
  if (version === undefined) {
    return usable.at(-1)?.certificate ?? null;
  }
  const known = usable.find(({ root }) => root.minVersion === null || versionReaches(version, root.minVersion));
  return known?.certificate ?? null;
}

export async function vendorCertificates(db: Db, scope: TenantScope, kid: string): Promise<CertificateRow[]> {
  return db
    .select()
    .from(issuerCertificates)
    .where(
      and(
        eq(issuerCertificates.vendorId, scope.vendorId),
        eq(issuerCertificates.productId, scope.productId),
        eq(issuerCertificates.mode, scope.mode),
        eq(issuerCertificates.kid, kid),
        eq(issuerCertificates.scheduled, false),
      ),
    )
    .orderBy(desc(issuerCertificates.installedAt), desc(issuerCertificates.id));
}

export function claimsOfCertificate(token: string) {
  return issuerClaimsSchema.parse(parseCompactJws(token, ISSUER_TYP).payload);
}

export function issuerOfCertificate(token: string): string {
  return String(parseCompactJws(token, ISSUER_TYP).payload.iss);
}

async function rootIdOfCertificate(db: Db, scope: TenantScope, token: string): Promise<string | null> {
  const iss = issuerOfCertificate(token);
  for (const root of await db.select().from(roots).where(rootsOf(scope))) {
    if ((await rootKidOf(root.publicKey)) === iss) {
      return root.id;
    }
  }
  return null;
}

export async function resellerCertificates(
  db: Db,
  scope: TenantScope,
  issuer: Pick<ResellerIssuerRow, "kid" | "certificate" | "exp">,
): Promise<RootCertificate[]> {
  const others = await db
    .select({
      rootId: resellerIssuerCertificates.rootId,
      token: resellerIssuerCertificates.token,
      exp: resellerIssuerCertificates.exp,
    })
    .from(resellerIssuerCertificates)
    .where(resellerSideWhere(scope, issuer.kid));
  if (!issuer.certificate || !issuer.exp) {
    return others;
  }
  const rootId = await rootIdOfCertificate(db, scope, issuer.certificate);
  return rootId ? [{ rootId, token: issuer.certificate, exp: issuer.exp }, ...others] : others;
}

function resellerSideWhere(scope: TenantScope, kid: string) {
  return and(
    eq(resellerIssuerCertificates.vendorId, scope.vendorId),
    eq(resellerIssuerCertificates.productId, scope.productId),
    eq(resellerIssuerCertificates.mode, scope.mode),
    eq(resellerIssuerCertificates.kid, kid),
  );
}

function distributionSideWhere(scope: TenantScope, kid: string) {
  return and(
    eq(distributionIssuerCertificates.vendorId, scope.vendorId),
    eq(distributionIssuerCertificates.productId, scope.productId),
    eq(distributionIssuerCertificates.mode, scope.mode),
    eq(distributionIssuerCertificates.kid, kid),
  );
}

export async function reissueFor(root: OpenRoot, scope: TenantScope, token: string, now: Date) {
  const claims = claimsOfCertificate(token);
  const policy: CertificatePolicy = {
    cap: claims.cap as CertificatePolicy["cap"],
    features: claims.features,
    limits: claims.limits,
    mdl: claims.mdl,
    mac: claims.mac,
  };
  return reissueIssuerCertificate(root.signer, {
    product: scope.productId,
    sub: claims.sub,
    jwk: claims.cnf.jwk,
    policy,
    now: numericDate(now),
    lifetimeSeconds: claims.exp - claims.iat,
    graceSeconds: claims.grace,
    name: claims.name,
  });
}

export async function reissueWithRoot<T extends { token: string }>(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  root: RootRow,
  items: readonly T[],
): Promise<{ item: T; signed: SignedSide }[]> {
  const opened = await openRootRow(deps, tx, scope, root);
  const reissued: { item: T; signed: SignedSide }[] = [];
  for (const item of items) {
    reissued.push({ item, signed: await reissueFor(opened, scope, item.token, deps.now()) });
  }
  return reissued;
}

export async function otherServingRoots(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: Pick<ModeRow, "rootId">,
): Promise<OpenRoot[]> {
  const opened: OpenRoot[] = [];
  for (const root of await activeRoots(tx, scope, mode)) {
    const isServing = root.id !== mode.rootId && signsOnServer(root);
    if (isServing && (await certifiedKids(tx, scope, root.id)).length > 0) {
      opened.push(await openRootRow(deps, tx, scope, root));
    }
  }
  return opened;
}

export async function storeResellerSide(
  tx: Tx,
  scope: TenantScope,
  input: { kid: string; rootId: string; token: string; nbf: Date; exp: Date; at: Date },
) {
  const values = { token: input.token, nbf: input.nbf, exp: input.exp };
  await tx
    .insert(resellerIssuerCertificates)
    .values({ ...scope, kid: input.kid, rootId: input.rootId, ...values, createdAt: input.at })
    .onConflictDoUpdate({
      target: [
        resellerIssuerCertificates.vendorId,
        resellerIssuerCertificates.productId,
        resellerIssuerCertificates.mode,
        resellerIssuerCertificates.kid,
        resellerIssuerCertificates.rootId,
      ],
      set: values,
    });
}

export async function storeDistributionSide(
  tx: Tx,
  scope: TenantScope,
  input: { kid: string; rootId: string; token: string; exp: Date; at: Date },
) {
  const values = { token: input.token, exp: input.exp };
  await tx
    .insert(distributionIssuerCertificates)
    .values({ ...scope, kid: input.kid, rootId: input.rootId, ...values, createdAt: input.at })
    .onConflictDoUpdate({
      target: [
        distributionIssuerCertificates.vendorId,
        distributionIssuerCertificates.productId,
        distributionIssuerCertificates.mode,
        distributionIssuerCertificates.kid,
        distributionIssuerCertificates.rootId,
      ],
      set: values,
    });
}

export async function swapResellerCertificate(
  tx: Tx,
  scope: TenantScope,
  row: ResellerIssuerRow,
  input: { rootId: string; token: string; nbf: Date; exp: Date; cap: string[]; at: Date },
) {
  const previousRootId = row.certificate ? await rootIdOfCertificate(tx, scope, row.certificate) : null;
  if (row.certificate && row.nbf && row.exp && previousRootId && previousRootId !== input.rootId) {
    await storeResellerSide(tx, scope, {
      kid: row.kid,
      rootId: previousRootId,
      token: row.certificate,
      nbf: row.nbf,
      exp: row.exp,
      at: input.at,
    });
  }
  await tx
    .delete(resellerIssuerCertificates)
    .where(and(resellerSideWhere(scope, row.kid), eq(resellerIssuerCertificates.rootId, input.rootId)));
  await tx
    .update(resellerIssuers)
    .set({ certificate: input.token, nbf: input.nbf, exp: input.exp, cap: input.cap })
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.kid, row.kid),
      ),
    );
}

export async function swapDistributionCertificate(
  tx: Tx,
  scope: TenantScope,
  row: DistributionIssuerRow,
  input: { rootId: string; token: string; exp: Date; at: Date },
) {
  const previousRootId = row.certificate ? await rootIdOfCertificate(tx, scope, row.certificate) : null;
  if (row.certificate && row.exp && previousRootId && previousRootId !== input.rootId) {
    await storeDistributionSide(tx, scope, {
      kid: row.kid,
      rootId: previousRootId,
      token: row.certificate,
      exp: row.exp,
      at: input.at,
    });
  }
  await tx
    .delete(distributionIssuerCertificates)
    .where(and(distributionSideWhere(scope, row.kid), eq(distributionIssuerCertificates.rootId, input.rootId)));
  await tx
    .update(distributionIssuers)
    .set({ certificate: input.token, exp: input.exp })
    .where(
      and(
        eq(distributionIssuers.vendorId, scope.vendorId),
        eq(distributionIssuers.productId, scope.productId),
        eq(distributionIssuers.mode, scope.mode),
        eq(distributionIssuers.kid, row.kid),
      ),
    );
}

type SignedSide = Awaited<ReturnType<typeof reissueFor>>;

type StoreSide = (
  tx: Tx,
  scope: TenantScope,
  input: { kid: string; rootId: string; signed: SignedSide; at: Date },
) => Promise<void>;

const storeResellerSigned: StoreSide = (tx, scope, { kid, rootId, signed, at }) =>
  storeResellerSide(tx, scope, {
    kid,
    rootId,
    token: signed.token,
    nbf: fromNumericDate(signed.claims.nbf),
    exp: fromNumericDate(signed.claims.exp),
    at,
  });

const storeDistributionSigned: StoreSide = (tx, scope, { kid, rootId, signed, at }) =>
  storeDistributionSide(tx, scope, {
    kid,
    rootId,
    token: signed.token,
    exp: fromNumericDate(signed.claims.exp),
    at,
  });

async function signSides(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { roots: readonly OpenRoot[]; sides: readonly { kid: string; token: string }[]; store: StoreSide },
) {
  for (const root of input.roots) {
    for (const side of input.sides) {
      const at = deps.now();
      const signed = await reissueFor(root, scope, side.token, at);
      await input.store(tx, scope, { kid: side.kid, rootId: root.row.id, signed, at });
    }
  }
}

export async function coSignReseller(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: Pick<ModeRow, "rootId">,
  input: { kid: string; token: string },
) {
  const roots = await otherServingRoots(deps, tx, scope, mode);
  await signSides(deps, tx, scope, { roots, sides: [input], store: storeResellerSigned });
}

export async function coSignDistribution(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: Pick<ModeRow, "rootId">,
  input: { kid: string; token: string },
) {
  const roots = await otherServingRoots(deps, tx, scope, mode);
  await signSides(deps, tx, scope, { roots, sides: [input], store: storeDistributionSigned });
}

async function renewResellerSides(deps: Deps, tx: Tx, scope: TenantScope, root: OpenRoot, warnFrom: Date) {
  const rows = await tx
    .select({ side: resellerIssuerCertificates })
    .from(resellerIssuerCertificates)
    .innerJoin(
      resellerIssuers,
      and(
        eq(resellerIssuers.vendorId, resellerIssuerCertificates.vendorId),
        eq(resellerIssuers.productId, resellerIssuerCertificates.productId),
        eq(resellerIssuers.mode, resellerIssuerCertificates.mode),
        eq(resellerIssuers.kid, resellerIssuerCertificates.kid),
      ),
    )
    .where(
      and(
        eq(resellerIssuerCertificates.vendorId, scope.vendorId),
        eq(resellerIssuerCertificates.productId, scope.productId),
        eq(resellerIssuerCertificates.mode, scope.mode),
        eq(resellerIssuerCertificates.rootId, root.row.id),
        eq(resellerIssuers.status, "active"),
        lte(resellerIssuerCertificates.exp, warnFrom),
      ),
    );
  const sides = rows.map(({ side }) => side);
  await signSides(deps, tx, scope, { roots: [root], sides, store: storeResellerSigned });
}

async function renewDistributionSides(deps: Deps, tx: Tx, scope: TenantScope, root: OpenRoot, warnFrom: Date) {
  const rows = await tx
    .select({ side: distributionIssuerCertificates })
    .from(distributionIssuerCertificates)
    .innerJoin(
      distributionIssuers,
      and(
        eq(distributionIssuers.vendorId, distributionIssuerCertificates.vendorId),
        eq(distributionIssuers.productId, distributionIssuerCertificates.productId),
        eq(distributionIssuers.mode, distributionIssuerCertificates.mode),
        eq(distributionIssuers.kid, distributionIssuerCertificates.kid),
      ),
    )
    .where(
      and(
        eq(distributionIssuerCertificates.vendorId, scope.vendorId),
        eq(distributionIssuerCertificates.productId, scope.productId),
        eq(distributionIssuerCertificates.mode, scope.mode),
        eq(distributionIssuerCertificates.rootId, root.row.id),
        eq(distributionIssuers.status, "active"),
        lte(distributionIssuerCertificates.exp, warnFrom),
      ),
    );
  const sides = rows.map(({ side }) => side);
  await signSides(deps, tx, scope, { roots: [root], sides, store: storeDistributionSigned });
}

export async function renewPartnerSides(deps: Deps, tx: Tx, scope: TenantScope, root: OpenRoot, warnFrom: Date) {
  await renewResellerSides(deps, tx, scope, root, warnFrom);
  await renewDistributionSides(deps, tx, scope, root, warnFrom);
}

function lastEnd(token: string): Date {
  const { exp, grace } = parseCompactJws(token, ISSUER_TYP).payload;
  return addSeconds(fromNumericDate(Number(exp)), Number(grace));
}

export async function certificatesUntilOf(db: Db, scope: TenantScope, root: RootRow): Promise<Date | null> {
  const iss = await rootKidOf(root.publicKey);
  const tenant = <T extends typeof issuerCertificates | typeof resellerIssuers | typeof distributionIssuers>(
    table: T,
  ) => and(eq(table.vendorId, scope.vendorId), eq(table.productId, scope.productId), eq(table.mode, scope.mode));
  const own = await db
    .select({ token: issuerCertificates.token })
    .from(issuerCertificates)
    .where(and(tenant(issuerCertificates), eq(issuerCertificates.rootId, root.id)));
  const resellerSide = await db
    .select({ token: resellerIssuerCertificates.token })
    .from(resellerIssuerCertificates)
    .where(eq(resellerIssuerCertificates.rootId, root.id));
  const distributionSide = await db
    .select({ token: distributionIssuerCertificates.token })
    .from(distributionIssuerCertificates)
    .where(eq(distributionIssuerCertificates.rootId, root.id));
  const resellerRows = await db
    .select({ token: resellerIssuers.certificate })
    .from(resellerIssuers)
    .where(tenant(resellerIssuers));
  const distributionRows = await db
    .select({ token: distributionIssuers.certificate })
    .from(distributionIssuers)
    .where(tenant(distributionIssuers));
  const tokens = [
    ...own,
    ...resellerSide,
    ...distributionSide,
    ...[...resellerRows, ...distributionRows].filter(
      (row): row is { token: string } => row.token !== null && issuerOfCertificate(row.token) === iss,
    ),
  ];
  let until: Date | null = null;
  for (const { token } of tokens) {
    const end = lastEnd(token);
    if (!until || end > until) {
      until = end;
    }
  }
  return until;
}

export async function kidsCertifiedBy(db: Db, scope: TenantScope, root: RootRow): Promise<Set<string>> {
  const iss = await rootKidOf(root.publicKey);
  const side = await db
    .select({ kid: resellerIssuerCertificates.kid })
    .from(resellerIssuerCertificates)
    .where(eq(resellerIssuerCertificates.rootId, root.id));
  const distributionSide = await db
    .select({ kid: distributionIssuerCertificates.kid })
    .from(distributionIssuerCertificates)
    .where(eq(distributionIssuerCertificates.rootId, root.id));
  const resellerRows = await db
    .select({ kid: resellerIssuers.kid, token: resellerIssuers.certificate })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
      ),
    );
  const distributionRows = await db
    .select({ kid: distributionIssuers.kid, token: distributionIssuers.certificate })
    .from(distributionIssuers)
    .where(
      and(
        eq(distributionIssuers.vendorId, scope.vendorId),
        eq(distributionIssuers.productId, scope.productId),
        eq(distributionIssuers.mode, scope.mode),
      ),
    );
  const certifiedHere = [...resellerRows, ...distributionRows]
    .filter((row) => row.token !== null && issuerOfCertificate(row.token) === iss)
    .map((row) => row.kid);
  return new Set([
    ...(await certifiedKids(db, scope, root.id)),
    ...side.map((row) => row.kid),
    ...distributionSide.map((row) => row.kid),
    ...certifiedHere,
  ]);
}

export async function activeResellerRows(db: Db, scope: TenantScope): Promise<ResellerIssuerRow[]> {
  return db
    .select()
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.status, "active"),
      ),
    );
}

export async function activeDistributionRows(db: Db, scope: TenantScope): Promise<DistributionIssuerRow[]> {
  return db
    .select()
    .from(distributionIssuers)
    .where(
      and(
        eq(distributionIssuers.vendorId, scope.vendorId),
        eq(distributionIssuers.productId, scope.productId),
        eq(distributionIssuers.mode, scope.mode),
        eq(distributionIssuers.status, "active"),
      ),
    );
}

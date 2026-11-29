import type { Db, Tx } from "@marquekey/db";
import { EXISTING_SUBSCRIPTION_STATUSES, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { licenseDocuments } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays, addSeconds } from "@marquekey/platform/time";
import { and, count, eq, exists, inArray, isNull, like, max, ne, or, type SQL, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { assignVendorPlan, DEV_PLAN_KEY, planIdOfKey } from "../cloud-plans/cloud-plans.service.ts";
import type { BaseDeps, Deps, Principal, Session } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { isReservedVendorSlug } from "../infra/host.ts";
import { srcUrlOf } from "../infra/host-routing.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { instanceSetting } from "../infra/settings.ts";
import { insertMembership } from "../members/members.service.ts";
import { startExampleProduct } from "../onboarding/onboarding.service.ts";
import { upsertTestLicense } from "../onboarding/onboarding.test-license.ts";
import { moveVendorSource } from "../products/products.service.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { singleVendorOf } from "../users/users.service.ts";

const SLUG_MAX_LENGTH = 63;
const SLUG_ATTEMPTS = 5;

export type VendorRow = typeof vendors.$inferSelect;

export function vendorSlugOf(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
  return slug || "vendor";
}

function withSuffix(base: string, n: number): string {
  const suffix = `-${n}`;
  return `${base.slice(0, SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}

const VENDOR_SLUG_LOCK = 801_108;

async function lockVendorSlugs(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(${VENDOR_SLUG_LOCK})`);
}

export async function insertVendorWithFreeSlug(
  deps: Pick<BaseDeps, "config">,
  tx: Tx,
  input: { name: string; at: Date },
): Promise<VendorRow> {
  await lockVendorSlugs(tx);
  const base = vendorSlugOf(input.name);
  const prefix = `${base.slice(0, SLUG_MAX_LENGTH - 2)}%`;
  const taken = new Set(
    (
      await tx
        .select({ slug: vendors.slug, previousSlug: vendors.previousSlug })
        .from(vendors)
        .where(or(like(vendors.slug, prefix), like(vendors.previousSlug, prefix)))
    ).flatMap((row) => [row.slug, row.previousSlug ?? row.slug]),
  );
  const regionKey =
    (await instanceSetting(tx, "instance.profile")) === "cloud" ? await instanceSetting(tx, "cloud.regionKey") : null;
  let n = 1;
  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt++) {
    let slug = n === 1 ? base : withSuffix(base, n);
    while (taken.has(slug) || isReservedVendorSlug(deps, slug)) {
      n += 1;
      slug = withSuffix(base, n);
    }
    const inserted = await tx
      .transaction((savepoint) =>
        savepoint
          .insert(vendors)
          .values({ id: newId("ven_", input.at), name: input.name, slug, regionKey, createdAt: input.at })
          .returning(),
      )
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          return [];
        }
        throw error;
      });
    const [vendor] = inserted;
    if (vendor) {
      return vendor;
    }
    taken.add(slug);
  }
  throw new Error("no free vendor slug after several attempts");
}

const MEMBERSHIPS_ORDER: Keyset = { sort: memberships.createdAt, id: memberships.id, direction: "asc" };

async function assertCloud(deps: BaseDeps) {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    throw notFound("route");
  }
}

function isFreeVendor(): SQL {
  const onDev = exists(
    sql`(select 1 from ${vendorPlans} join ${cloudPlans} on ${eq(cloudPlans.id, vendorPlans.planId)} where ${and(
      eq(vendorPlans.vendorId, vendors.id),
      eq(cloudPlans.key, DEV_PLAN_KEY),
    )})`,
  );
  const scheduledDowngrade = exists(
    sql`(select 1 from ${vendorSubscriptions} where ${and(
      eq(vendorSubscriptions.vendorId, vendors.id),
      eq(vendorSubscriptions.cancelAtPeriodEnd, true),
      inArray(vendorSubscriptions.status, [...EXISTING_SUBSCRIPTION_STATUSES]),
    )})`,
  );
  return sql`(${onDev} or ${scheduledDowngrade})`;
}

export async function assertFreeVendorAvailable(tx: Tx, userId: string, exceptVendorId?: string) {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
  const [owned] = await tx
    .select({ total: count() })
    .from(memberships)
    .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.role, "owner"),
        isNotDeletedVendor,
        ne(vendors.status, "deleting"),
        exceptVendorId === undefined ? undefined : ne(vendors.id, exceptVendorId),
        isFreeVendor(),
      ),
    );
  if ((owned?.total ?? 0) > 0) {
    throw new AppError(
      "free_vendor_limit",
      defineMessage("you already own a vendor on the Dev plan, or one that goes back to Dev at the end of its period"),
    );
  }
}

export async function assertFreeVendorAvailableOnReturn(tx: Tx, userId: string, vendorId: string) {
  const [returning] = await tx
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.id, vendorId), isFreeVendor()));
  if (returning) {
    await assertFreeVendorAvailable(tx, userId, vendorId);
  }
}

export async function createCloudVendor(
  deps: Deps,
  tx: Tx,
  input: { userId: string; vendorName: string; via?: "email" | "github" | "google" },
) {
  const now = deps.now();
  const devPlanId = await planIdOfKey(tx, DEV_PLAN_KEY);
  if (!devPlanId) {
    throw new AppError("signup_unavailable", defineMessage("vendors cannot be created on this instance right now"));
  }
  await assertFreeVendorAvailable(tx, input.userId);
  const vendor = await insertVendorWithFreeSlug(deps, tx, { name: input.vendorName, at: now });
  const scoped = await withVendor({ ...deps, db: tx }, vendor.id);
  const membershipId = newId("mem_", now);
  await insertMembership(tx, {
    id: membershipId,
    vendorId: vendor.id,
    userId: input.userId,
    role: "owner",
    isVendorCreator: true,
    createdAt: now,
  });
  await assignVendorPlan(tx, { vendorId: vendor.id, planId: devPlanId, assignedBy: "signup", at: now });
  const principal: Principal = {
    vendorId: vendor.id,
    mode: "test",
    resellerId: null,
    credentialKind: "cookie",
    userId: input.userId,
    role: "owner",
    breakGlass: null,
    apiKey: null,
    session: null,
    productIds: null,
    grants: null,
  };
  const productId = await startExampleProduct(scoped, principal);
  const testLicense = await upsertTestLicense(scoped, principal, productId);
  await recordEvent(
    tx,
    { type: "user", id: input.userId },
    {
      action: "vendor.signed_up",
      vendorId: vendor.id,
      at: now,
      data: {
        userId: input.userId,
        plan: DEV_PLAN_KEY,
        productId,
        licenseId: testLicense.license.id,
        via: input.via ?? "email",
      },
    },
  );
  return { vendor, membershipId, productId };
}

export async function listMyVendors(deps: BaseDeps, session: Session, request: PageRequest) {
  await assertCloud(deps);
  const currentId = session.vendorId ?? (await singleVendorOf(deps.db, session.userId));
  const window = await pageWindow(deps.db, request, "mem_");
  const rows = await deps.db
    .select({
      membershipId: memberships.id,
      createdAt: memberships.createdAt,
      role: memberships.role,
      id: vendors.id,
      name: vendors.name,
      slug: vendors.slug,
      status: vendors.status,
      plan: cloudPlans.key,
      blocksNewVendor: sql<boolean>`${and(eq(memberships.role, "owner"), ne(vendors.status, "deleting"), isFreeVendor())}`,
    })
    .from(memberships)
    .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
    .leftJoin(vendorPlans, eq(vendorPlans.vendorId, vendors.id))
    .leftJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(and(eq(memberships.userId, session.userId), isNotDeletedVendor, afterPosition(window, MEMBERSHIPS_ORDER)))
    .orderBy(...orderOf(MEMBERSHIPS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.membershipId }),
    (row) => ({
      id: row.id,
      membershipId: row.membershipId,
      name: row.name,
      slug: row.slug,
      status: row.status,
      role: row.role,
      plan: row.plan,
      blocksNewVendor: row.blocksNewVendor,
      isCurrent: row.id === currentId,
    }),
  );
}

export async function createVendor(deps: Deps, session: Session, input: { name: string }) {
  await assertCloud(deps);
  const { vendor, membershipId } = await deps.db.transaction((tx) =>
    createCloudVendor(deps, tx, { userId: session.userId, vendorName: input.name }),
  );
  return {
    id: vendor.id,
    membershipId,
    name: vendor.name,
    slug: vendor.slug,
    status: vendor.status,
    role: "owner" as const,
    plan: DEV_PLAN_KEY,
    blocksNewVendor: true,
    isCurrent: false,
  };
}

async function vendorHostOf(db: Db | Tx, slug: string): Promise<string | null> {
  const domain = await instanceSetting(db, "cloud.vendorHostDomain");
  return domain === null ? null : `${slug}.${domain}`;
}

async function slugView(deps: Deps, vendorId: string) {
  const [vendor] = await deps.db.select().from(vendors).where(eq(vendors.id, vendorId));
  if (!vendor) {
    throw notFound("route");
  }
  const days = await instanceSetting(deps.db, "cloud.slug.editableDays");
  const editableUntil = addDays(vendor.createdAt, days);
  const isEditable = vendor.slugChangedAt === null && days > 0 && deps.now() < editableUntil;
  return {
    slug: vendor.slug,
    host: await vendorHostOf(deps.db, vendor.slug),
    previousSlug: vendor.previousSlug,
    aliasUntil: vendor.slugAliasUntil?.toISOString() ?? null,
    isEditable,
    editableUntil: isEditable ? editableUntil.toISOString() : null,
  };
}

export async function getVendorSlug(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  return slugView(deps, principal.vendorId);
}

function slugTaken(slug: string) {
  return new AppError(
    "vendor_slug_taken",
    defineMessage("slug: {slug} is taken; choose another one"),
    { slug },
    { setting: "slug" },
  );
}

export async function changeVendorSlug(deps: Deps, principal: Principal, input: { slug: string }) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  if (isReservedVendorSlug(deps, input.slug)) {
    throw slugTaken(input.slug);
  }
  const now = deps.now();
  const current = await slugView(deps, principal.vendorId);
  if (!current.isEditable) {
    throw new AppError("vendor_slug_locked", defineMessage("the slug of this vendor can no longer change"));
  }
  if (current.slug === input.slug) {
    return current;
  }
  await deps.db
    .transaction(async (tx) => {
      await lockVendorSlugs(tx);
      const [vendor] = await tx
        .select()
        .from(vendors)
        .where(and(eq(vendors.id, principal.vendorId), isNull(vendors.slugChangedAt)))
        .for("update");
      if (!vendor) {
        throw new AppError("vendor_slug_locked", defineMessage("the slug of this vendor can no longer change"));
      }
      const [used] = await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.previousSlug, input.slug));
      if (used) {
        throw slugTaken(input.slug);
      }
      const oldHost = await vendorHostOf(tx, vendor.slug);
      const graceSeconds = await instanceSetting(tx, "productHosts.aliasGraceSeconds");
      const [documents] = oldHost
        ? await tx
            .select({ until: max(licenseDocuments.exp) })
            .from(licenseDocuments)
            .where(and(eq(licenseDocuments.vendorId, vendor.id), eq(licenseDocuments.srcHost, oldHost)))
        : [];
      const until = documents?.until && documents.until > now ? documents.until : now;
      const aliasUntil = addSeconds(until, graceSeconds);
      await tx
        .update(vendors)
        .set({ slug: input.slug, previousSlug: vendor.slug, slugAliasUntil: aliasUntil, slugChangedAt: now })
        .where(eq(vendors.id, vendor.id));
      const newHost = await vendorHostOf(tx, input.slug);
      if (oldHost !== null && newHost !== null) {
        await moveVendorSource(tx, vendor.id, srcUrlOf(oldHost), srcUrlOf(newHost), now);
      }
      await recordEvent(tx, principalActor(principal), {
        action: "vendor.slug_changed",
        vendorId: vendor.id,
        at: now,
        data: { from: vendor.slug, to: input.slug, aliasUntil: aliasUntil.toISOString() },
      });
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw slugTaken(input.slug);
      }
      throw error;
    });
  return slugView(deps, principal.vendorId);
}

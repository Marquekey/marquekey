import { portalUrls } from "@marquekey/contracts/public";
import type { Db } from "@marquekey/db";
import { activationLinks } from "@marquekey/db/activation-links";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq, gt, isNull } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Actor, BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite } from "../infra/host-routing.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { defaultSiteBases } from "../infra/site-urls.ts";
import { assertLicenseServes, type LicenseRow } from "../licenses/licenses.documents.ts";
import { licenseEventBase, ownedLicense } from "../licenses/licenses.view.ts";
import { siteBases } from "../links/links.urls.ts";
import { orderInstance } from "../orders/orders.service.ts";
import {
  assertPortalEnabled,
  type LicenseRowWith,
  managedLicense,
  type PortalRequest,
  portalBuyer,
  visibleLicenseRow,
} from "../portal/portal.service.ts";
import { productSrc } from "../product-hosts/product-hosts.service.ts";
import { storeHostOf } from "../store-accounts/store-accounts.session.ts";
import {
  activationCodeHash,
  displayedActivationCode,
  generateActivationCode,
  normalizedActivationCode,
} from "./activation-links.codes.ts";

const WINDOW_SECONDS = 3600;
const SAFE_SCHEME = /^[a-z][a-z0-9+.-]{1,31}$/;
const UNSAFE_SCHEMES = new Set(["javascript", "data", "vbscript", "file", "blob", "about", "http", "https"]);

export function activationCodeInvalid() {
  return new AppError("activation_code_invalid", defineMessage("the activation code is not valid or has expired"));
}

export async function limitCodeAttempts(deps: Pick<BaseDeps, "db" | "now">, ip: string) {
  const max = await instanceSetting(deps.db, "activationLinks.maxAttemptsPerIpPerHour");
  try {
    await enforceRateLimit(
      deps.db,
      `activation-code:${rateLimitAddress(ip)}`,
      { max, seconds: WINDOW_SECONDS },
      deps.now(),
    );
  } catch (error) {
    if (error instanceof AppError && error.code === "rate_limited") {
      throw new AppError(
        "activation_code_rate_limited",
        defineMessage("too many activation codes tried, try again later"),
        {},
        { ...error.extra },
      );
    }
    throw error;
  }
}

async function productOf(db: Db | Tx, license: Pick<LicenseRow, "vendorId" | "productId">) {
  const [product] = await db
    .select()
    .from(products)
    .where(and(eq(products.vendorId, license.vendorId), eq(products.id, license.productId)));
  if (!product) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  return product;
}

async function portalBaseOf(deps: Pick<BaseDeps, "config" | "now">, tx: Tx, license: LicenseRow) {
  const owner = {
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    brandId: null,
    productId: license.productId,
    mode: testOrLive(license.mode),
  };
  return (await defaultSiteBases(deps, tx, owner)).portal;
}

async function insertLink(
  deps: Pick<BaseDeps, "now">,
  tx: Tx,
  input: {
    license: LicenseRow;
    actor: Actor;
    createdBy: { kind: "user" | "store_customer"; id: string };
    portalBase: string;
    slug: string;
  },
) {
  const now = deps.now();
  const { license } = input;
  assertLicenseServes(license, now);
  const minutes = await vendorSetting(tx, license.vendorId, "activationLinks.ttlMinutes");
  const code = generateActivationCode();
  const [link] = await tx
    .insert(activationLinks)
    .values({
      id: newId("alk_", now),
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      licenseId: license.id,
      codeHash: activationCodeHash(code),
      createdByKind: input.createdBy.kind,
      createdBy: input.createdBy.id,
      expiresAt: addMinutes(now, minutes),
      createdAt: now,
    })
    .returning();
  if (!link) {
    throw new Error("the activation link was not inserted");
  }
  await recordEvent(tx, input.actor, {
    action: "activation_link.created",
    ...licenseEventBase(license, now),
    data: { activationLinkId: link.id, licenseId: license.id, expiresAt: link.expiresAt.toISOString() },
  });
  const shown = displayedActivationCode(code);
  return {
    id: link.id,
    licenseId: license.id,
    url: portalUrls(input.portalBase, input.slug, testOrLive(license.mode)).activationCode(shown),
    code: shown,
    expiresAt: link.expiresAt.toISOString(),
  };
}

export async function createActivationLink(deps: Deps, principal: Principal, licenseId: string) {
  return deps.db.transaction(async (tx) => {
    const license = await ownedLicense(tx, principal, licenseId, "update");
    const product = await productOf(tx, license);
    return insertLink(deps, tx, {
      license,
      actor: principalActor(principal),
      createdBy: { kind: "user", id: principal.userId },
      portalBase: await portalBaseOf(deps, tx, license),
      slug: product.slug,
    });
  });
}

export async function createPortalActivationLink(deps: Deps, request: PortalRequest, licenseId: string) {
  const managed = await managedLicense(deps, request, licenseId);
  assertPortalEnabled(managed.row);
  return insertPortalLink(deps, request, managed.row, managed.buyer.id);
}

function orderNotFound() {
  return new AppError("not_found", defineMessage("order not found"));
}

export async function createOrderActivationLink(deps: Deps, request: PortalRequest, orderId: string) {
  const portal = await portalBuyer(deps, request);
  const { host, buyer } = portal;
  const [order] = await deps.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, host.vendorId),
        host.productId === null ? undefined : eq(orders.productId, host.productId),
        eq(orders.mode, host.mode),
        resellerMatches(orders.resellerId, host),
        eq(orders.storeCustomerId, buyer.id),
        eq(orders.id, orderId),
      ),
    );
  if (order?.status !== "paid" || order.licenseId === null || orderInstance(order) === null) {
    throw orderNotFound();
  }
  const row = await visibleLicenseRow(deps, portal, order.licenseId);
  if (!row || row.license.customerId !== order.customerId || row.license.productId !== order.productId) {
    throw orderNotFound();
  }
  assertPortalEnabled(row);
  const max = await instanceSetting(deps.db, "portal.changesPerCustomerPerHour");
  await enforceRateLimit(
    deps.db,
    `portal:order-activation-link:${buyer.id}`,
    { max, seconds: WINDOW_SECONDS },
    deps.now(),
  );
  return insertPortalLink(deps, request, row, buyer.id);
}

async function insertPortalLink(deps: Deps, request: PortalRequest, row: LicenseRowWith, buyerId: string) {
  const site = await servedSite(deps, request.hostname);
  if (!site) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  const bases = await siteBases(deps, site, request.access.authority ?? request.hostname);
  return deps.db.transaction(async (tx) => {
    const [license] = await tx
      .select()
      .from(licenses)
      .where(
        and(
          eq(licenses.vendorId, row.license.vendorId),
          eq(licenses.productId, row.license.productId),
          eq(licenses.mode, row.license.mode),
          eq(licenses.id, row.license.id),
        ),
      )
      .for("update");
    if (!license) {
      throw new AppError("not_found", defineMessage("license not found"));
    }
    return insertLink(deps, tx, {
      license,
      actor: { type: "store_customer", id: buyerId },
      createdBy: { kind: "store_customer", id: buyerId },
      portalBase: bases.portal,
      slug: row.product.slug,
    });
  });
}

function deepLinkOf(scheme: string | null, code: string, server: string): string | null {
  if (scheme === null || !SAFE_SCHEME.test(scheme) || UNSAFE_SCHEMES.has(scheme)) {
    return null;
  }
  return `${scheme}://activate?${new URLSearchParams({ code, server }).toString()}`;
}

export async function activationLinkPage(
  deps: BaseDeps,
  request: Pick<PortalRequest, "hostname" | "access"> & { code: string; ip: string },
) {
  await limitCodeAttempts(deps, request.ip);
  const host = await storeHostOf(deps, request.hostname, request.access);
  const normalized = normalizedActivationCode(request.code);
  if (normalized === null) {
    throw activationCodeInvalid();
  }
  const now = deps.now();
  const [found] = await deps.db
    .select({ link: activationLinks, product: products, planName: plans.name, scheme: storeSettings.deepLinkScheme })
    .from(activationLinks)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activationLinks.vendorId),
        eq(licenses.productId, activationLinks.productId),
        eq(licenses.mode, activationLinks.mode),
        eq(licenses.id, activationLinks.licenseId),
      ),
    )
    .innerJoin(products, and(eq(products.vendorId, licenses.vendorId), eq(products.id, licenses.productId)))
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, licenses.vendorId),
        eq(plans.productId, licenses.productId),
        eq(plans.mode, licenses.mode),
        eq(plans.id, licenses.planId),
      ),
    )
    .leftJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, licenses.vendorId),
        eq(storeSettings.productId, licenses.productId),
        eq(storeSettings.mode, licenses.mode),
      ),
    )
    .where(
      and(
        eq(activationLinks.codeHash, activationCodeHash(normalized)),
        eq(activationLinks.vendorId, host.vendorId),
        eq(activationLinks.mode, host.mode),
        host.productId === null ? undefined : eq(activationLinks.productId, host.productId),
        resellerMatches(licenses.resellerId, host),
        isNull(activationLinks.redeemedAt),
        gt(activationLinks.expiresAt, now),
        isNull(products.archivedAt),
      ),
    );
  if (!found) {
    throw activationCodeInvalid();
  }
  const code = displayedActivationCode(normalized);
  const server = await productSrc(deps, found.product, host.mode, host.resellerId);
  return {
    code,
    product: { slug: found.product.slug, name: found.product.name },
    planName: found.planName,
    expiresAt: found.link.expiresAt.toISOString(),
    deepLink: deepLinkOf(found.scheme, code, server),
  };
}

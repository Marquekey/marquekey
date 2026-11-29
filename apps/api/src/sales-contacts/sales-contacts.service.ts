import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { resellers } from "@marquekey/db/resellers";
import { salesContacts } from "@marquekey/db/sales-contacts";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { brandSelector, resolveBrand } from "../brand/brand.service.ts";
import { enqueueChatMessages } from "../chat-integrations/chat-integrations.service.ts";
import { enqueueTemplatedEmail } from "../emails/emails.queue.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { publicScopeOf } from "../links/links.service.ts";
import { siteBases } from "../links/links.urls.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { chatIdsOf } from "../store-settings/store-settings.service.ts";

const WINDOW_SECONDS = 3600;

export interface SalesContactInput {
  name: string;
  email: string;
  company?: string | undefined;
  message?: string | undefined;
  planHint?: string | undefined;
  instance?: string | undefined;
  website?: string | undefined;
}

export interface SalesContactRequest {
  host: string;
  hostname: string;
  slug: string;
  mode: LiveOrTest | undefined;
  ip: string;
}

function truncatedAddress(ip: string): string {
  const address = rateLimitAddress(ip);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) {
    return address.replace(/\.\d+$/, ".0");
  }
  return address;
}

async function limitRequests(deps: Deps, ip: string) {
  const max = await instanceSetting(deps.db, "salesContacts.maxPerIpPerHour");
  try {
    await enforceRateLimit(
      deps.db,
      `sales-contact:${rateLimitAddress(ip)}`,
      { max, seconds: WINDOW_SECONDS },
      deps.now(),
    );
  } catch (error) {
    if (error instanceof AppError && error.code === "rate_limited") {
      throw new AppError(
        "sales_contact_rate_limited",
        defineMessage("too many contact requests, try again later"),
        {},
        {
          ...error.extra,
        },
      );
    }
    throw error;
  }
}

function recipientsOf(emails: unknown, supportEmail: string | null): string[] {
  const own = Array.isArray(emails) ? emails.filter((email): email is string => typeof email === "string") : [];
  if (own.length > 0) {
    return own;
  }
  return supportEmail === null ? [] : [supportEmail];
}

export async function requestSalesContact(deps: Deps, request: SalesContactRequest, input: SalesContactInput) {
  await limitRequests(deps, request.ip);
  const now = deps.now();
  const id = newId("slc_", now);
  if (input.website !== undefined && input.website !== "") {
    return { id };
  }
  const { site, product, mode, settings } = await publicScopeOf(deps, request.hostname, request.slug, request.mode);
  if (!settings.contactSalesEnabled) {
    throw new AppError("contact_sales_disabled", defineMessage("contact sales is turned off for this product"));
  }
  const brand = await resolveBrand(
    deps.db,
    site.vendorId,
    await brandSelector(deps, site.vendorId, {
      resellerId: site.resellerId,
      brandId: site.brandId,
      productId: product.id,
    }),
  );
  const bases = await siteBases(deps, site, request.host);
  const mail = (tx: Tx, to: string) =>
    enqueueTemplatedEmail(tx, deps, {
      key: "sales_contact_received",
      to,
      locale: null,
      vendor: { id: site.vendorId, mode },
      resellerId: site.resellerId,
      productId: product.id,
      origin: bases.store,
      values: {
        "contact.name": input.name,
        "contact.email": input.email,
        "contact.message": input.message ?? "",
        "product.name": product.name,
      },
    });
  if (site.resellerId !== null) {
    const resellerId = site.resellerId;
    await deps.db.transaction(async (tx: Tx) => {
      const [reseller] = await tx
        .select({ contactEmail: resellers.contactEmail })
        .from(resellers)
        .where(and(eq(resellers.vendorId, site.vendorId), eq(resellers.id, resellerId)));
      for (const to of new Set([brand.supportEmail, reseller?.contactEmail].filter((email) => email != null))) {
        await mail(tx, to);
      }
    });
    return { id };
  }
  await deps.db.transaction(async (tx: Tx) => {
    await tx.insert(salesContacts).values({
      id,
      vendorId: site.vendorId,
      productId: product.id,
      mode,
      email: input.email,
      name: input.name,
      company: input.company ?? null,
      message: input.message ?? null,
      planHint: input.planHint ?? null,
      instanceJkt: input.instance ?? null,
      ipTruncated: truncatedAddress(request.ip),
      createdAt: now,
    });
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "sales.contact_requested",
        vendorId: site.vendorId,
        productId: product.id,
        mode,
        at: now,
        data: {
          salesContactId: id,
          name: input.name,
          email: input.email,
          company: input.company ?? null,
          message: input.message ?? null,
          planHint: input.planHint ?? null,
          instance: input.instance ?? null,
        },
      },
    );
    const noticeId = await emitNotice(tx, {
      type: "sales.contact_received",
      vendorId: site.vendorId,
      resellerId: null,
      mode,
      subject: { type: "sales_contact", ref: id, name: input.name },
      data: {
        salesContactId: id,
        productName: product.name,
        email: input.email,
        company: input.company ?? null,
        planHint: input.planHint ?? null,
      },
      dedupeKey: id,
      at: now,
    });
    if (noticeId !== null) {
      await enqueueChatMessages(tx, {
        vendorId: site.vendorId,
        mode,
        eventId: noticeId,
        eventType: "sales.contact_received",
        integrationIds: chatIdsOf(settings),
        now,
      });
    }
    for (const to of recipientsOf(settings.contactSales.emails, brand.supportEmail)) {
      await mail(tx, to);
    }
  });
  return { id };
}

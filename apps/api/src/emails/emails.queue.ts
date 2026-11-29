import type { Mode } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { emailTemplates } from "@marquekey/db/email-templates";
import { emailOutbox } from "@marquekey/db/emails";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { productHosts } from "@marquekey/db/product-hosts";
import { users } from "@marquekey/db/users";
import { type ApiMessage, type Locale, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { EMAIL_DEFAULTS, type EmailKey } from "@marquekey/i18n/emails";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  type BrandSelector,
  brandPoweredBy,
  brandSelector,
  emailBrandOf,
  resolveBrand,
} from "../brand/brand.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { translate } from "../infra/i18n.ts";
import { vendorSetting } from "../infra/settings.ts";
import { escapeHtml } from "./emails.markdown.ts";
import { type EmailBrand, NEUTRAL_COLORS, renderEmail } from "./emails.render.ts";

export const EMAILS_CHANNEL = "emails";

export const SECRET_VARIABLES = ["license.key", "link.url", "payment.url", "activation.url"] as const;

export const HIDDEN_SECRET = "[hidden]";

const NO_REPLY_LOCAL_PART = "no-reply";

export interface MailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo: string | null;
  fromName: string | null;
  fromAddress?: string | null;
  secrets: readonly string[];
}

function withoutSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (current, secret) => current.replaceAll(secret, HIDDEN_SECRET).replaceAll(escapeHtml(secret), HIDDEN_SECRET),
    text,
  );
}

export function redactedPayload(payload: MailPayload): MailPayload {
  const secrets = [...(payload.secrets ?? [])].sort((a, b) => b.length - a.length);
  return {
    ...payload,
    subject: withoutSecrets(payload.subject, secrets),
    text: withoutSecrets(payload.text, secrets),
    html: withoutSecrets(payload.html, secrets),
    secrets: [],
  };
}

export interface QueuedVendor {
  id: string;
  mode: Mode;
}

type QueueDeps = Pick<Deps, "secrets" | "now">;
type TemplatedDeps = QueueDeps & Pick<Deps, "log" | "marquekeyPublicKeys">;

async function isVendorUser(tx: Tx, vendorId: string, email: string): Promise<boolean> {
  const sameEmail = sql`lower(${users.email}) = lower(${email})`;
  const [member] = await tx
    .select({ id: users.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.vendorId, vendorId), sameEmail))
    .limit(1);
  if (member) {
    return true;
  }
  const [resellerMember] = await tx
    .select({ id: users.id })
    .from(resellerMembers)
    .innerJoin(users, eq(users.id, resellerMembers.userId))
    .where(and(eq(resellerMembers.vendorId, vendorId), sameEmail))
    .limit(1);
  return resellerMember !== undefined;
}

export function outboxAad(id: string): string {
  return `email_outbox:${id}`;
}

export async function queueMail(tx: Tx, deps: QueueDeps, vendor: QueuedVendor | null, payload: MailPayload) {
  const at = deps.now();
  const id = newId("out_", at);
  const isMember = vendor !== null && (await isVendorUser(tx, vendor.id, payload.to));
  const delivery =
    vendor && testOrLive(vendor.mode) === "test" ? await vendorSetting(tx, vendor.id, "emails.testModeDelivery") : null;
  const isHeld = delivery !== null && (delivery === "capture_only" || !isMember);
  await tx.insert(emailOutbox).values({
    id,
    vendorId: vendor?.id ?? null,
    mode: vendor?.mode ?? null,
    payloadEnc: await deps.secrets.seal(
      tx,
      vendor ? { vendorId: vendor.id } : "instance",
      JSON.stringify({ ...payload, secrets: payload.secrets.filter((secret) => secret.length > 0) }),
      outboxAad(id),
    ),
    status: isHeld ? "suppressed_test" : "pending",
    countsTowardQuota: vendor !== null && !isMember,
    nextAttemptAt: at,
    createdAt: at,
  });
  if (!isHeld) {
    await tx.execute(sql`select pg_notify(${EMAILS_CHANNEL}, '')`);
  }
  return id;
}

export async function brandOf(db: Db | Tx, vendorId: string, at: Date, selector?: BrandSelector): Promise<EmailBrand> {
  const brand = emailBrandOf(await resolveBrand(db, vendorId, selector));
  const given = Object.fromEntries(Object.entries(brand.colors).filter(([, value]) => typeof value === "string"));
  return {
    ...brand,
    poweredBy: await brandPoweredBy(db, vendorId, selector?.resellerId, at),
    colors: { ...NEUTRAL_COLORS, ...given },
  };
}

export async function resellerFromAddress(
  tx: Tx,
  vendorId: string,
  resellerId: string,
  supportEmail: string | null,
): Promise<string | null> {
  if (supportEmail !== null) {
    return supportEmail;
  }
  const [host] = await tx
    .select({ host: productHosts.host })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, vendorId),
        eq(productHosts.resellerId, resellerId),
        isNotNull(productHosts.verifiedAt),
        isNull(productHosts.retiredAt),
      ),
    )
    .orderBy(asc(productHosts.host))
    .limit(1);
  return host ? `${NO_REPLY_LOCAL_PART}@${host.host}` : null;
}

export interface TemplateText {
  subject: string;
  bodyMd: string;
  source: "default" | "vendor" | "product";
}

export async function loadTemplate(
  tx: Db | Tx,
  vendorId: string,
  productId: string | null,
  key: EmailKey,
  locale: Locale,
): Promise<TemplateText> {
  const rows = await tx
    .select()
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.vendorId, vendorId),
        eq(emailTemplates.key, key),
        eq(emailTemplates.locale, locale),
        productId === null
          ? isNull(emailTemplates.productId)
          : or(isNull(emailTemplates.productId), eq(emailTemplates.productId, productId)),
      ),
    );
  const product = rows.find((row) => row.productId !== null);
  const vendor = rows.find((row) => row.productId === null);
  if (product) {
    return { subject: product.subject, bodyMd: product.bodyMd, source: "product" };
  }
  if (vendor) {
    return { subject: vendor.subject, bodyMd: vendor.bodyMd, source: "vendor" };
  }
  const fallback = EMAIL_DEFAULTS[locale][key];
  return { subject: fallback.subject, bodyMd: fallback.body, source: "default" };
}

export interface TemplatedEmail {
  key: EmailKey;
  to: string;
  locale: string | null;
  vendor: QueuedVendor;
  resellerId?: string | null;
  productId?: string | null;
  values: Readonly<Record<string, string>>;
  origin?: string | null;
  actions?: readonly { label: ApiMessage; url: string }[];
}

export async function enqueueTemplatedEmail(tx: Tx, deps: TemplatedDeps, email: TemplatedEmail) {
  const fallback = resolveLocale(await vendorSetting(tx, email.vendor.id, "locales.default")) ?? SOURCE_LOCALE;
  const locale = resolveLocale(email.locale) ?? fallback;
  const template = await loadTemplate(tx, email.vendor.id, email.productId ?? null, email.key, locale);
  const resellerId = email.resellerId ?? null;
  const selector = await brandSelector({ ...deps, db: tx }, email.vendor.id, {
    resellerId,
    productId: email.productId ?? null,
    locale,
  });
  const brand = await brandOf(tx, email.vendor.id, deps.now(), selector);
  const rendered = renderEmail({
    locale,
    subject: template.subject,
    bodyMd: template.bodyMd,
    values: email.values,
    brand,
    origin: email.origin ?? null,
    isTest: testOrLive(email.vendor.mode) === "test",
    actions: (email.actions ?? []).map((action) => ({ label: translate(locale, action.label), url: action.url })),
  });
  return queueMail(tx, deps, email.vendor, {
    to: email.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    replyTo: brand.supportEmail,
    fromName: brand.name || null,
    ...(resellerId === null
      ? {}
      : { fromAddress: await resellerFromAddress(tx, email.vendor.id, resellerId, brand.supportEmail) }),
    secrets: SECRET_VARIABLES.map((name) => email.values[name] ?? ""),
  });
}

import { isIP } from "node:net";
import { emailSenders } from "@marquekey/db/email-templates";
import { emailOutbox } from "@marquekey/db/emails";
import { addSeconds, startOfUtcMonth } from "@marquekey/platform/time";
import { and, asc, count, eq, gte, inArray, sql } from "drizzle-orm";
import { planQuotaOf } from "../cloud-plans/cloud-plans.service.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { MailSendError, type OutgoingMail, type SmtpEndpoint } from "../infra/mail-transport.ts";
import { readSettings } from "../infra/settings.ts";
import { type MailPayload, outboxAad, redactedPayload } from "./emails.queue.ts";
import { readSmtp } from "./emails.smtp.ts";

const ERROR_CODE = /^[A-Za-z0-9_]{1,64}$/;

interface Claimed {
  id: string;
  vendorId: string | null;
  payloadEnc: string;
  attempts: number;
  countsTowardQuota: boolean;
}

interface Route {
  endpoint: SmtpEndpoint;
  isOwn: boolean;
  address: string;
  name: string | null;
  fallbackName: string | null;
}

interface Limits {
  connectionTimeoutMs: number;
  socketTimeoutMs: number;
  deadlineMs: number;
  allowPrivate: boolean;
}

interface Sweep {
  leasedUntil: Date;
  maxAttempts: number;
  retryBaseSeconds: number;
}

export const passwordAad = (vendorId: string) => `email_senders:${vendorId}:password`;

function parseFrom(from: string): { name: string | null; address: string } {
  const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(from);
  return match
    ? { name: match[1]?.trim() || null, address: (match[2] ?? "").trim() }
    : { name: null, address: from.trim() };
}

export async function smtpTarget(
  deps: Pick<Deps, "outbound">,
  host: string,
  port: number,
  options: { allowPrivate: boolean; timeoutMs: number },
): Promise<{ host: string; port: number }> {
  const network = deps.outbound.network;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const addresses = isIP(host)
    ? [host]
    : await Promise.race([
        network.resolve(host).catch(() => []),
        new Promise<string[]>((resolve) => {
          timer = setTimeout(() => resolve([]), options.timeoutMs);
        }),
      ]).finally(() => clearTimeout(timer));
  const [address] = addresses;
  if (!address) {
    throw new MailSendError("unreachable", `${host} does not resolve`);
  }
  if (!addresses.every((candidate) => network.isAllowed(candidate, options.allowPrivate))) {
    throw new MailSendError("address_not_allowed", `${host} resolves to an address that is not allowed`);
  }
  return network.connectTo(address, port);
}

type Sender = typeof emailSenders.$inferSelect;

function isOwnSender(
  sender: Sender,
): sender is Sender & { host: string; port: number; security: NonNullable<Sender["security"]> } {
  return Boolean(sender.host && sender.port && sender.security);
}

const LIMIT_SETTINGS = [
  "emails.connectionTimeoutSeconds",
  "emails.socketTimeoutSeconds",
  "emails.sendDeadlineSeconds",
  "emails.smtpAllowPrivateHosts",
] as const;

function limitsOf(settings: Awaited<ReturnType<typeof readSettings<(typeof LIMIT_SETTINGS)[number]>>>): Limits {
  return {
    connectionTimeoutMs: settings["emails.connectionTimeoutSeconds"] * 1000,
    socketTimeoutMs: settings["emails.socketTimeoutSeconds"] * 1000,
    deadlineMs: settings["emails.sendDeadlineSeconds"] * 1000,
    allowPrivate: settings["emails.smtpAllowPrivateHosts"],
  };
}

async function routeOf(deps: Deps, vendorId: string | null, limits: Limits): Promise<Route> {
  const timeouts = {
    connectionTimeoutMs: limits.connectionTimeoutMs,
    socketTimeoutMs: limits.socketTimeoutMs,
    deadlineMs: limits.deadlineMs,
  };
  const [sender] = vendorId ? await deps.db.select().from(emailSenders).where(eq(emailSenders.vendorId, vendorId)) : [];
  if (sender && isOwnSender(sender)) {
    const target = await smtpTarget(deps, sender.host, sender.port, {
      allowPrivate: limits.allowPrivate,
      timeoutMs: limits.connectionTimeoutMs,
    });
    const password = sender.passwordEnc
      ? await deps.secrets.open(
          deps.db,
          { vendorId: sender.vendorId },
          sender.passwordEnc,
          passwordAad(sender.vendorId),
        )
      : null;
    return {
      endpoint: {
        ...target,
        servername: sender.host,
        security: sender.security,
        auth: sender.username && password !== null ? { user: sender.username, pass: password } : null,
        ...timeouts,
      },
      isOwn: true,
      address: sender.fromAddress,
      name: sender.fromName,
      fallbackName: null,
    };
  }
  const instance = await readSmtp(deps);
  if (!instance) {
    throw new MailSendError("email_not_set_up", "email is not set up");
  }
  const from = parseFrom(instance.from);
  return {
    endpoint: {
      host: instance.host,
      port: instance.port,
      servername: null,
      security: instance.security,
      auth: instance.username && instance.password ? { user: instance.username, pass: instance.password } : null,
      ...timeouts,
    },
    isOwn: false,
    address: sender?.fromAddress ?? from.address,
    name: sender?.fromName ?? null,
    fallbackName: from.name,
  };
}

export async function sendInstanceTestEmail(
  deps: Deps,
  to: string,
  mail: { subject: string; text: string; html: string },
) {
  const route = await routeOf(deps, null, limitsOf(await readSettings(deps.db, LIMIT_SETTINGS)));
  const from = { name: route.fallbackName ?? "", address: route.address };
  await deps.mail.send(route.endpoint, {
    messageId: `<test-${crypto.randomUUID()}@${domainOf(from.address)}>`,
    from,
    to,
    replyTo: null,
    ...mail,
  });
}

function domainOf(address: string): string {
  return address.split("@")[1] ?? "localhost";
}

async function deliverClaimed(
  deps: Deps,
  claimed: { row: Claimed; route: Route | Error; isOverQuota: boolean },
  sweep: Sweep,
  stuck: MailSendError | null,
): Promise<MailSendError | null> {
  const { row, route } = claimed;
  const scope = row.vendorId ? { vendorId: row.vendorId } : ("instance" as const);
  const aad = outboxAad(row.id);
  const owned = and(
    eq(emailOutbox.id, row.id),
    eq(emailOutbox.status, "pending"),
    eq(emailOutbox.nextAttemptAt, sweep.leasedUntil),
  );
  if (stuck || deps.now() >= sweep.leasedUntil) {
    await deps.db
      .update(emailOutbox)
      .set({
        attempts: sql`${emailOutbox.attempts} - 1`,
        nextAttemptAt: deps.now(),
        ...(stuck ? { lastError: stuck.code } : {}),
      })
      .where(owned);
    return stuck;
  }
  if (claimed.isOverQuota) {
    await deps.db
      .update(emailOutbox)
      .set({
        status: "held_quota",
        attempts: sql`${emailOutbox.attempts} - 1`,
        nextAttemptAt: startOfUtcMonth(deps.now(), 1),
      })
      .where(owned);
    return null;
  }
  let emptied: string | undefined;
  try {
    const payload = JSON.parse(await deps.secrets.open(deps.db, scope, row.payloadEnc, aad)) as MailPayload;
    emptied = await deps.secrets.seal(deps.db, scope, JSON.stringify(redactedPayload(payload)), aad);
    if (route instanceof Error) {
      throw route;
    }
    const from = payload.fromAddress
      ? { name: payload.fromName ?? "", address: payload.fromAddress }
      : { name: route.name ?? payload.fromName ?? route.fallbackName ?? "", address: route.address };
    const mail: OutgoingMail = {
      messageId: `<${row.id.toLowerCase()}@${domainOf(from.address)}>`,
      from,
      to: payload.to,
      replyTo: payload.replyTo,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    };
    await deps.mail.send(route.endpoint, mail);
  } catch (error) {
    const isLast = row.attempts >= sweep.maxAttempts;
    const retryAt = addSeconds(deps.now(), sweep.retryBaseSeconds * 2 ** (row.attempts - 1));
    const code = error instanceof Error && "code" in error ? error.code : null;
    await deps.db
      .update(emailOutbox)
      .set({
        lastError: typeof code === "string" && ERROR_CODE.test(code) ? code : "send_failed",
        ...(isLast ? { status: "failed" as const, payloadEnc: emptied } : { nextAttemptAt: retryAt }),
      })
      .where(owned);
    deps.log("emails.send_failed", { emailId: row.id, attempts: row.attempts, ...failureOf(error) });
    return error instanceof MailSendError && error.code === "send_deadline_exceeded" ? error : null;
  }
  await deps.db
    .update(emailOutbox)
    .set({
      status: "sent",
      sentAt: deps.now(),
      lastError: null,
      payloadEnc: emptied,
      ...(route instanceof Error || !route.isOwn ? {} : { countsTowardQuota: false }),
    })
    .where(owned);
  return null;
}

async function quotaLeftOf(deps: Deps, vendorId: string, now: Date): Promise<number | null> {
  const quota = await planQuotaOf(deps.db, vendorId, "quotas.emailsPerMonth", now);
  if (quota === null) {
    return null;
  }
  const [sent] = await deps.db
    .select({ total: count() })
    .from(emailOutbox)
    .where(
      and(
        eq(emailOutbox.vendorId, vendorId),
        eq(emailOutbox.status, "sent"),
        eq(emailOutbox.countsTowardQuota, true),
        gte(emailOutbox.sentAt, startOfUtcMonth(now)),
      ),
    );
  return quota - (sent?.total ?? 0);
}

async function monthlyQuotaLeft(deps: Deps, routes: ReadonlyMap<string | null, Route | Error>, now: Date) {
  const left = new Map<string, number>();
  for (const [vendorId, route] of routes) {
    if (vendorId === null || route instanceof Error || route.isOwn) {
      continue;
    }
    const quota = await quotaLeftOf(deps, vendorId, now);
    if (quota !== null) {
      left.set(vendorId, quota);
    }
  }
  return left;
}

async function releaseHeldEmails(deps: Deps, now: Date, batchSize: number) {
  const isHeld = eq(emailOutbox.status, "held_quota");
  const held = await deps.db.selectDistinct({ vendorId: emailOutbox.vendorId }).from(emailOutbox).where(isHeld);
  for (const { vendorId } of held) {
    if (vendorId === null) {
      continue;
    }
    const [sender] = await deps.db.select().from(emailSenders).where(eq(emailSenders.vendorId, vendorId));
    const left = sender && isOwnSender(sender) ? null : await quotaLeftOf(deps, vendorId, now);
    if (left !== null && left <= 0) {
      continue;
    }
    const ids = deps.db
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(and(isHeld, eq(emailOutbox.vendorId, vendorId)))
      .orderBy(asc(emailOutbox.createdAt))
      .limit(Math.min(left ?? batchSize, batchSize));
    await deps.db
      .update(emailOutbox)
      .set({ status: "pending", nextAttemptAt: now })
      .where(and(isHeld, inArray(emailOutbox.id, ids)));
  }
}

export async function sendQueuedEmails(deps: Deps): Promise<number> {
  const settings = await readSettings(deps.db, [
    "emails.batchSize",
    "emails.maxAttempts",
    "emails.retryBaseSeconds",
    "emails.leaseSeconds",
    ...LIMIT_SETTINGS,
  ]);
  const limits = limitsOf(settings);
  const now = deps.now();
  await releaseHeldEmails(deps, now, settings["emails.batchSize"]);
  const sweep: Sweep = {
    leasedUntil: addSeconds(now, settings["emails.leaseSeconds"]),
    maxAttempts: settings["emails.maxAttempts"],
    retryBaseSeconds: settings["emails.retryBaseSeconds"],
  };
  const claimed = await deps.db.execute<{
    id: string;
    vendor_id: string | null;
    payload_enc: string;
    attempts: number;
    counts_toward_quota: boolean;
  }>(sql`
    update email_outbox
       set next_attempt_at = ${sweep.leasedUntil.toISOString()}::timestamptz, attempts = attempts + 1
     where id in (
       select id from email_outbox
        where status = 'pending' and next_attempt_at <= ${now.toISOString()}::timestamptz
        order by next_attempt_at, created_at
        limit ${settings["emails.batchSize"]}
        for update skip locked)
    returning id, vendor_id, payload_enc, attempts, counts_toward_quota`);
  const rows: Claimed[] = claimed.map((row) => ({
    id: row.id,
    vendorId: row.vendor_id,
    payloadEnc: row.payload_enc,
    attempts: row.attempts,
    countsTowardQuota: row.counts_toward_quota,
  }));
  const vendorIds = [...new Set(rows.map((row) => row.vendorId))];
  const routes = new Map(
    await Promise.all(
      vendorIds.map(
        async (vendorId) =>
          [
            vendorId,
            await routeOf(deps, vendorId, limits).catch((error: unknown) =>
              error instanceof Error ? error : new Error(String(error)),
            ),
          ] as const,
      ),
    ),
  );
  const quotaLeft = await monthlyQuotaLeft(deps, routes, now);
  const lanes = new Map<string, { row: Claimed; route: Route | Error; isOverQuota: boolean }[]>();
  for (const row of rows) {
    const route = routes.get(row.vendorId) ?? new Error("no route");
    const left = row.vendorId === null || !row.countsTowardQuota ? undefined : quotaLeft.get(row.vendorId);
    if (row.vendorId !== null && left !== undefined) {
      quotaLeft.set(row.vendorId, left - 1);
    }
    const lane = route instanceof Error || route.isOwn ? `vendor:${row.vendorId ?? ""}` : "instance";
    lanes.set(lane, [...(lanes.get(lane) ?? []), { row, route, isOverQuota: left !== undefined && left <= 0 }]);
  }
  const settled = await Promise.allSettled(
    [...lanes.values()].map(async (lane) => {
      let stuck: MailSendError | null = null;
      for (const { row, route, isOverQuota } of lane) {
        stuck = (await deliverClaimed(deps, { row, route, isOverQuota }, sweep, stuck)) ?? stuck;
      }
    }),
  );
  for (const result of settled) {
    if (result.status === "rejected") {
      deps.log("emails.lane_failed", failureOf(result.reason));
    }
  }

  return rows.length;
}

import { z } from "@hono/zod-openapi";
import { emailSenders } from "@marquekey/db/email-templates";
import { emailOutbox } from "@marquekey/db/emails";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { SecretUnavailableError } from "../infra/crypto.ts";
import { dnsLimits, lookupTxt } from "../infra/dns.ts";
import { AppError } from "../infra/errors.ts";
import { MailSendError } from "../infra/mail-transport.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { readSettings } from "../infra/settings.ts";
import { type MailPayload, outboxAad, redactedPayload } from "./emails.queue.ts";
import { passwordAad, smtpTarget } from "./emails.send.ts";

export const SMTP_SECURITIES = ["tls", "starttls", "none"] as const;

export const SenderInputSchema = z.strictObject({
  fromAddress: z.email().max(320),
  fromName: z.string().trim().min(1).max(200).nullable(),
  dkimSelector: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,63}$/)
    .nullable(),
  smtp: z
    .strictObject({
      host: z
        .string()
        .trim()
        .min(1)
        .max(253)
        .regex(/^[A-Za-z0-9.-]+$/),
      port: z.number().int().min(1).max(65_535),
      security: z.enum(SMTP_SECURITIES),
      username: z.string().trim().min(1).max(320).nullable(),
      password: z.string().min(1).max(1_024).optional(),
    })
    .nullable(),
});
export type SenderInput = z.infer<typeof SenderInputSchema>;

type SenderRow = typeof emailSenders.$inferSelect;

const PASSWORD_REQUIRED = defineMessage("password: enter the password of the SMTP user");
const PASSWORD_AGAIN = defineMessage("password: enter the password again when the host or the user changes");
const SENDER_MISSING = defineMessage("save the sender of your emails first");
const OUTBOX_NOT_FOUND = defineMessage("email not found");
const HOST_NOT_ALLOWED = defineMessage("host: the SMTP server resolves to an address this instance does not allow");

export function senderView(row: SenderRow | undefined) {
  return {
    isConfigured: row !== undefined,
    fromAddress: row?.fromAddress ?? null,
    fromName: row?.fromName ?? null,
    dkimSelector: row?.dkimSelector ?? null,
    usesOwnSmtp: row?.host != null,
    host: row?.host ?? null,
    port: row?.port ?? null,
    security: row?.security ?? null,
    username: row?.username ?? null,
    hasStoredCredential: Boolean(row?.passwordEnc),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

async function currentSender(db: BaseDeps["db"], vendorId: string): Promise<SenderRow | undefined> {
  const [row] = await db.select().from(emailSenders).where(eq(emailSenders.vendorId, vendorId));
  return row;
}

export async function getSender(deps: BaseDeps, principal: Principal) {
  return senderView(await currentSender(deps.db, principal.vendorId));
}

export async function putSender(deps: Deps, principal: Principal, input: SenderInput) {
  if (input.smtp) {
    const settings = await readSettings(deps.db, ["emails.smtpAllowPrivateHosts", "emails.connectionTimeoutSeconds"]);
    await smtpTarget(deps, input.smtp.host, input.smtp.port, {
      allowPrivate: settings["emails.smtpAllowPrivateHosts"],
      timeoutMs: settings["emails.connectionTimeoutSeconds"] * 1000,
    }).catch((error: unknown) => {
      if (error instanceof MailSendError && error.code === "address_not_allowed") {
        throw new AppError("invalid_request", HOST_NOT_ALLOWED, {}, { setting: "smtp.host" });
      }
      if (!(error instanceof MailSendError)) {
        throw error;
      }
    });
  }
  const saved = await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(emailSenders)
      .where(eq(emailSenders.vendorId, principal.vendorId))
      .for("update");
    const smtp = input.smtp;
    let passwordEnc: string | null = null;
    if (smtp?.username) {
      const isSameAccount = current?.host === smtp.host && current?.username === smtp.username;
      if (smtp.password) {
        passwordEnc = await deps.secrets.seal(
          tx,
          { vendorId: principal.vendorId },
          smtp.password,
          passwordAad(principal.vendorId),
        );
      } else if (current?.passwordEnc && isSameAccount) {
        passwordEnc = current.passwordEnc;
      } else {
        throw new AppError(
          "invalid_request",
          current?.passwordEnc ? PASSWORD_AGAIN : PASSWORD_REQUIRED,
          {},
          { setting: "smtp.password" },
        );
      }
    }
    const now = deps.now();
    const values = {
      fromAddress: input.fromAddress,
      fromName: input.fromName,
      dkimSelector: input.dkimSelector,
      host: smtp?.host ?? null,
      port: smtp?.port ?? null,
      security: smtp?.security ?? null,
      username: smtp?.username ?? null,
      passwordEnc,
      updatedBy: principal.userId,
      updatedAt: now,
    };
    const [row] = await tx
      .insert(emailSenders)
      .values({ vendorId: principal.vendorId, ...values })
      .onConflictDoUpdate({ target: emailSenders.vendorId, set: values })
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "email_sender.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { fromAddress: input.fromAddress, host: smtp?.host ?? null },
    });
    return row;
  });
  return senderView(saved);
}

type RecordStatus = "pass" | "missing" | "unknown" | "not_checked";

function statusOf(result: Awaited<ReturnType<typeof lookupTxt>>, accepts: (record: string) => boolean) {
  if (result === null) {
    return { status: "unknown" as RecordStatus, record: null };
  }
  const record = result.records.find(accepts) ?? null;
  return { status: (record ? "pass" : "missing") as RecordStatus, record };
}

export async function checkSenderDns(deps: Deps, principal: Principal) {
  const sender = await currentSender(deps.db, principal.vendorId);
  if (!sender) {
    throw new AppError("email_sender_not_configured", SENDER_MISSING);
  }
  const limit = await readSettings(deps.db, ["emails.dnsChecksPerHour"]);
  await enforceRateLimit(
    deps.db,
    `emails:dns:${principal.vendorId}`,
    { max: limit["emails.dnsChecksPerHour"], seconds: 3600 },
    deps.now(),
  );
  const domain = sender.fromAddress.split("@")[1] ?? "";
  const limits = await dnsLimits(deps.db);
  const [spf, dmarc, dkim] = await Promise.all([
    lookupTxt(deps.dns, domain, limits),
    lookupTxt(deps.dns, `_dmarc.${domain}`, limits),
    sender.dkimSelector ? lookupTxt(deps.dns, `${sender.dkimSelector}._domainkey.${domain}`, limits) : null,
  ]);
  return {
    domain,
    spf: statusOf(spf, (record) => /^v=spf1(\s|$)/i.test(record)),
    dkim: {
      selector: sender.dkimSelector,
      ...(dkim === null
        ? { status: "not_checked" as RecordStatus, record: null }
        : statusOf(dkim, (record) => /v=DKIM1|(^|;)\s*p=/i.test(record))),
    },
    dmarc: statusOf(dmarc, (record) => /^v=DMARC1(\s|;|$)/i.test(record)),
  };
}

type OutboxRow = typeof emailOutbox.$inferSelect;

type OpenSecret = (sealed: string, aad: string) => Promise<string>;

const OUTBOX_ORDER: Keyset = { sort: emailOutbox.createdAt, id: emailOutbox.id, direction: "desc" };

async function outboxView(open: OpenSecret, row: OutboxRow) {
  let payload: MailPayload | null = null;
  try {
    payload = JSON.parse(await open(row.payloadEnc, outboxAad(row.id))) as MailPayload;
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) {
      throw error;
    }
  }
  const isPreview = row.status === "suppressed_test" && row.mode !== null && row.mode !== "live";
  const shown = payload && !isPreview ? redactedPayload(payload) : payload;
  const summary = {
    id: row.id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
    to: shown?.to ?? null,
    subject: payload ? redactedPayload(payload).subject : null,
  };
  return { summary, html: shown?.html ?? null, text: shown?.text ?? null };
}

type OutboxSummary = Awaited<ReturnType<typeof outboxView>>["summary"];

function visibleOutbox(principal: Principal) {
  return and(eq(emailOutbox.vendorId, principal.vendorId), eq(emailOutbox.mode, principal.mode));
}

export async function listOutbox(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { status?: OutboxRow["status"] | undefined },
) {
  const window = await pageWindow(deps.db, request, "out_");
  const rows = await deps.db
    .select()
    .from(emailOutbox)
    .where(
      and(
        visibleOutbox(principal),
        request.status === undefined ? undefined : eq(emailOutbox.status, request.status),
        afterPosition(window, OUTBOX_ORDER),
      ),
    )
    .orderBy(...orderOf(OUTBOX_ORDER))
    .limit(window.limit + 1);
  const open = deps.secrets.opener(deps.db, { vendorId: principal.vendorId });
  const views = await Promise.all(rows.map(async (row) => [row.id, (await outboxView(open, row)).summary] as const));
  const summaries = new Map<string, OutboxSummary>(views);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => summaries.get(row.id) as OutboxSummary,
  );
}

export async function getOutbox(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(emailOutbox)
    .where(and(visibleOutbox(principal), eq(emailOutbox.id, id)));
  if (!row) {
    throw new AppError("not_found", OUTBOX_NOT_FOUND);
  }
  const open = deps.secrets.opener(deps.db, { vendorId: principal.vendorId });
  const { summary, html, text } = await outboxView(open, row);
  return { ...summary, html, text };
}

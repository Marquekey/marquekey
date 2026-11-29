import { instanceSettings, type SettingScope, settingChanges, vendorSettings } from "@marquekey/db/settings";
import { defineMessage, type Locale, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { SETTINGS } from "@marquekey/platform/settings";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { recordEvent, recordUserEvent } from "../audit/audit.service.ts";
import { escapeHtml } from "../emails/emails.markdown.ts";
import { layoutHtml, layoutText } from "../emails/emails.render.ts";
import { sendInstanceTestEmail } from "../emails/emails.send.ts";
import { readSmtp, SMTP_SECRET, type SmtpInput, type SmtpStored } from "../emails/emails.smtp.ts";
import type { Actor, BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, failureOf, messageOf } from "../infra/errors.ts";
import { translate } from "../infra/i18n.ts";
import { CLOUD_FIXED, CLOUD_NOT_APPLICABLE_PREFIXES } from "../infra/profile-restrictions.ts";
import { defaultOf, instanceSetting, isSettingKey, type SettingKey, storedValue } from "../infra/settings.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";

export interface SettingChange {
  name: string;
  value?: unknown;
}

const NOT_IN_SCOPE = defineMessage("{name}: not a setting of this scope");
const READ_ONLY = defineMessage("{name}: read-only; the installer sets it");
const NOT_IN_CLOUD = defineMessage("{name}: not available in the cloud profile");
const TWICE = defineMessage("{name}: appears twice");
const OUT_OF_RANGE = defineMessage("{name}: {detail}");
const INVALID_VALUE = defineMessage("{name}: the value does not match the type or the range of the setting");
const PASSWORD_REQUIRED = defineMessage("password: enter the password of the SMTP user");
const PASSWORD_AGAIN = defineMessage(
  "password: enter the password again when the host, the security or the user changes",
);

const jsonValue = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

function keysOf(scope: SettingScope): SettingKey[] {
  return (Object.keys(SETTINGS) as SettingKey[]).filter((key) => SETTINGS[key].scope === scope).sort();
}

const schemas = new Map<SettingKey, Record<string, unknown>>();

function jsonSchemaOf(key: SettingKey): Record<string, unknown> {
  const cached = schemas.get(key);
  if (cached) {
    return cached;
  }
  const { $schema: _, ...schema } = z.toJSONSchema(SETTINGS[key].schema, { unrepresentable: "any" });
  schemas.set(key, schema);
  return schema;
}

function view(key: SettingKey, stored: ReadonlyMap<string, unknown>, locale: Locale) {
  const entry = SETTINGS[key];
  const { value, isDefault } = storedValue(key, stored);
  return {
    name: key,
    label: translate(locale, entry.label),
    group: translate(locale, entry.group),
    value,
    default: defaultOf(key),
    isDefault,
    isReadOnly: entry.readOnly,
    isPlanControlled: entry.planControlled,
    schema: jsonSchemaOf(key),
  };
}

function invalid(name: string, message = NOT_IN_SCOPE, values: Record<string, string> = {}): AppError {
  return new AppError("invalid_request", message, { name, ...values }, { setting: name });
}

function validated(
  scope: SettingScope,
  changes: readonly SettingChange[],
  writable: ReadonlySet<string> = new Set(),
): Map<SettingKey, unknown> {
  const values = new Map<SettingKey, unknown>();
  for (const { name, value } of changes) {
    if (!isSettingKey(name) || SETTINGS[name].scope !== scope) {
      throw invalid(name);
    }
    if (SETTINGS[name].readOnly && !writable.has(name)) {
      throw invalid(name, READ_ONLY);
    }
    if (values.has(name)) {
      throw invalid(name, TWICE);
    }
    const parsed = SETTINGS[name].schema.safeParse(value);
    if (!parsed.success) {
      const detail = parsed.error.issues[0]?.message;
      throw detail ? invalid(name, OUT_OF_RANGE, { detail }) : invalid(name, INVALID_VALUE);
    }
    values.set(name, parsed.data);
  }
  return values;
}

function actorId(actor: Actor): string {
  return actor.type === "system" ? "system" : `${actor.type}:${actor.id}`;
}

interface Target {
  scope: SettingScope;
  vendorId: string | null;
  actor: Actor;
}

async function readStored(db: BaseDeps["db"] | Tx, target: Target, keys?: string[]) {
  const rows =
    target.scope === "vendor"
      ? await db
          .select({ key: vendorSettings.key, value: vendorSettings.value })
          .from(vendorSettings)
          .where(
            and(
              eq(vendorSettings.vendorId, target.vendorId ?? ""),
              keys ? inArray(vendorSettings.key, keys) : undefined,
            ),
          )
      : await db
          .select({ key: instanceSettings.key, value: instanceSettings.value })
          .from(instanceSettings)
          .where(keys ? inArray(instanceSettings.key, keys) : undefined);
  return new Map(rows.map((row) => [row.key, row.value]));
}

async function lockStored(tx: Tx, target: Target, keys: string[]) {
  if (target.scope === "vendor") {
    await tx
      .select({ key: vendorSettings.key })
      .from(vendorSettings)
      .where(and(eq(vendorSettings.vendorId, target.vendorId ?? ""), inArray(vendorSettings.key, keys)))
      .for("update");
    return;
  }
  await tx
    .select({ key: instanceSettings.key })
    .from(instanceSettings)
    .where(inArray(instanceSettings.key, keys))
    .for("update");
}

async function upsert(tx: Tx, target: Target, key: string, value: unknown, at: Date) {
  if (target.scope === "vendor") {
    await tx
      .insert(vendorSettings)
      .values({ vendorId: target.vendorId ?? "", key, value: jsonValue(value), updatedAt: at })
      .onConflictDoUpdate({
        target: [vendorSettings.vendorId, vendorSettings.key],
        set: { value: jsonValue(value), updatedAt: at },
      });
    return;
  }
  await tx
    .insert(instanceSettings)
    .values({ key, value: jsonValue(value), updatedAt: at })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: jsonValue(value), updatedAt: at } });
}

async function recordChanges(tx: Tx, target: Target, changed: { key: string; old: unknown; new: unknown }[], at: Date) {
  for (const change of changed) {
    await tx.insert(settingChanges).values({
      id: newId("setc_", at),
      scope: target.scope,
      vendorId: target.vendorId,
      key: change.key,
      old: change.old === undefined ? null : jsonValue(change.old),
      new: jsonValue(change.new),
      actor: actorId(target.actor),
      at,
    });
  }
}

async function recordTargetEvent(tx: Tx, target: Target, keys: string[], at: Date) {
  if (target.scope === "vendor" && target.vendorId) {
    await recordEvent(tx, target.actor, { action: "settings.updated", vendorId: target.vendorId, at, data: { keys } });
    return;
  }
  if (target.actor.type === "user") {
    await recordUserEvent(tx, target.actor.id, "instance_settings.updated", at, { keys });
  }
}

export async function listSettings(deps: BaseDeps, target: Target, locale: Locale) {
  const stored = await readStored(deps.db, target);
  return keysOf(target.scope).map((key) => view(key, stored, locale));
}

function assertAllowedByProfile(profile: string, values: ReadonlyMap<SettingKey, unknown>) {
  if (profile !== "cloud") {
    return;
  }
  for (const [name, value] of values) {
    const isFixed = Object.hasOwn(CLOUD_FIXED, name) && JSON.stringify(CLOUD_FIXED[name]) !== JSON.stringify(value);
    if (isFixed || CLOUD_NOT_APPLICABLE_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      throw invalid(name, NOT_IN_CLOUD);
    }
  }
}

export async function seedInstanceSettings(tx: Tx, values: ReadonlyMap<string, unknown>, at: Date) {
  const target: Target = { scope: "instance", vendorId: null, actor: { type: "system" } };
  const keys = [...values.keys()];
  await lockStored(tx, target, keys);
  const before = await readStored(tx, target, keys);
  const changed = [...values]
    .map(([key, value]) => ({ key, old: before.get(key), new: value }))
    .filter((change) => JSON.stringify(change.old) !== JSON.stringify(change.new));
  for (const { key, new: value } of changed) {
    await upsert(tx, target, key, value, at);
  }
  await recordChanges(tx, target, changed, at);
  return changed.map((change) => change.key);
}

export async function updateSettings(
  deps: BaseDeps,
  target: Target,
  changes: readonly SettingChange[],
  locale: Locale,
) {
  const values = validated(target.scope, changes);
  const keys = [...values.keys()];
  await deps.db.transaction(async (tx) => {
    const at = deps.now();
    if (target.scope === "instance") {
      assertAllowedByProfile(await instanceSetting(tx, "instance.profile"), values);
    }
    await lockStored(tx, target, keys);
    const before = await readStored(tx, target, keys);
    const changed = [...values].map(([key, value]) => ({ key, old: before.get(key), new: value }));
    for (const { key, new: value } of changed) {
      await upsert(tx, target, key, value, at);
    }
    await recordChanges(tx, target, changed, at);
    await recordTargetEvent(tx, target, keys, at);
  });
  return listSettings(deps, target, locale);
}

const INSTALLER_SETTINGS: ReadonlySet<string> = new Set(["installer.hosts", "security.trustedProxyHops"]);

export const CLOUD_DEPLOY_SETTINGS: ReadonlySet<string> = new Set([
  "security.trustedProxyHops",
  "cloud.vendorHostDomain",
  "cloud.edge.allowedCidrs",
  "storageDestinations.allowPrivateAddresses",
  "cloud.data.destinationId",
]);

export function applyInstallerSettings(deps: BaseDeps, changes: readonly SettingChange[]) {
  return applyAllowedSettings(deps, changes, INSTALLER_SETTINGS);
}

export async function applyAllowedSettings(
  deps: BaseDeps,
  changes: readonly SettingChange[],
  allowed: ReadonlySet<string>,
) {
  const outside = changes.find((change) => !allowed.has(change.name));
  if (outside) {
    throw invalid(outside.name);
  }
  const values = validated("instance", changes, allowed);
  await deps.db.transaction(async (tx) => {
    const at = deps.now();
    await seedInstanceSettings(tx, values, at);
  });
}

export function vendorTarget(principal: Principal): Target {
  return {
    scope: "vendor",
    vendorId: principal.vendorId,
    actor: principal.apiKey ? { type: "api_key", id: principal.apiKey.id } : { type: "user", id: principal.userId },
  };
}

export function instanceTarget(userId: string): Target {
  return { scope: "instance", vendorId: null, actor: { type: "user", id: userId } };
}

function smtpView(stored: SmtpStored | null) {
  return {
    isConfigured: stored !== null,
    host: stored?.host ?? null,
    port: stored?.port ?? null,
    security: stored?.security ?? null,
    username: stored?.username ?? null,
    hasStoredCredential: Boolean(stored?.password),
    from: stored?.from ?? null,
  };
}

export async function getEmailSettings(deps: Deps) {
  return smtpView(await readSmtp(deps));
}

function passwordFor(input: SmtpInput, current: SmtpStored | null): string | null {
  if (input.username === null) {
    return null;
  }
  if (input.password) {
    return input.password;
  }
  const isSameAccount =
    current !== null &&
    current.host === input.host &&
    current.security === input.security &&
    current.username === input.username;
  if (current?.password && !isSameAccount) {
    throw new AppError("invalid_request", PASSWORD_AGAIN, {}, { setting: "password" });
  }
  if (!current?.password) {
    throw new AppError("invalid_request", PASSWORD_REQUIRED, {}, { setting: "password" });
  }
  return current.password;
}

const TEST_EMAIL_FAILED = defineMessage("the test email could not be sent: {reason}");
const TEST_EMAIL_NOT_SET_UP = defineMessage("save the email server first; no server is set up yet");

export async function sendTestEmail(deps: Deps, user: { email: string; locale: string | null }) {
  if ((await readSmtp(deps)) === null) {
    throw new AppError("invalid_request", TEST_EMAIL_NOT_SET_UP);
  }
  const locale = resolveLocale(user.locale) ?? SOURCE_LOCALE;
  const lines = [
    translate(locale, defineMessage("The instance can send email.")),
    translate(locale, defineMessage("Invitations, password resets and license keys go out with this server.")),
  ];
  const layout = { brand: null, origin: null, locale };
  try {
    await sendInstanceTestEmail(deps, user.email, {
      subject: translate(locale, defineMessage("Test email")),
      text: layoutText(layout, lines.join("\n\n")),
      html: layoutHtml(layout, lines.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`).join("\n")),
    });
  } catch (error) {
    deps.log("email.test_failed", failureOf(error));
    throw new AppError("invalid_request", TEST_EMAIL_FAILED, { reason: messageOf(error).slice(0, 300) });
  }
  return { status: "sent" as const, to: user.email };
}

export async function updateEmailSettings(deps: Deps, userId: string, input: SmtpInput) {
  const current = await readSmtp(deps);
  const { password: _, ...visible } = input;
  const stored: SmtpStored = { ...visible, password: passwordFor(input, current) };
  await deps.db.transaction(async (tx) => {
    const at = deps.now();
    await writeInstanceSecret(tx, deps, SMTP_SECRET, JSON.stringify(stored), at);
    const target = instanceTarget(userId);
    const old = current ? { ...current, password: undefined } : undefined;
    await recordChanges(tx, target, [{ key: "email.smtp", old, new: visible }], at);
    await recordUserEvent(tx, userId, "email_settings.updated", at, { host: visible.host });
  });
  return smtpView(stored);
}

import type { DocumentMode } from "@marquekey/contracts/primitives";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { z } from "zod";

export type Owner = "F" | "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "U";

function build<K extends string, V>(keys: readonly K[], make: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<K, V>;
}

function keysOf<R extends Record<string, unknown>>(record: R): (keyof R & string)[] {
  return Object.keys(record);
}

export const ERROR_STATUSES = [400, 401, 402, 403, 404, 409, 410, 413, 415, 422, 426, 429, 500, 502, 503, 504] as const;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];

export interface ErrorEntry {
  status: ErrorStatus;
  owner: Owner;
  message: ApiMessage;
  nextStep: ApiMessage;
  docPath: string;
}

export interface ErrorInput {
  status: ErrorStatus;
  message: ApiMessage;
  nextStep: ApiMessage;
}

export function defineErrors<const R extends Record<string, ErrorInput>>(
  owner: Owner,
  inputs: R,
): Record<keyof R & string, ErrorEntry> {
  return build(keysOf(inputs), (code) => ({ ...inputs[code], owner, docPath: `errors/${code}` }) as ErrorEntry);
}

export const DOCS_ORIGIN = "https://docs.marquekey.com";

export function docUrlOf(entry: Pick<ErrorEntry, "docPath">): string {
  return `${DOCS_ORIGIN}/${entry.docPath}`;
}

export const looseEventData = z.record(z.string(), z.unknown());

export interface EventEntry {
  webhook: boolean;
  owner: Owner;
  dataSchema: z.ZodType;
}

export function defineEvents<const W extends readonly string[], const I extends readonly string[]>(
  owner: Owner,
  names: { webhook: W; internal: I },
  dataSchemas: Partial<Record<W[number] | I[number], z.ZodType>> = {},
): Record<W[number] | I[number], EventEntry> {
  const schemas: Record<string, z.ZodType | undefined> = dataSchemas;
  const entry = (webhook: boolean) => (name: string) => ({
    webhook,
    owner,
    dataSchema: schemas[name] ?? looseEventData,
  });
  return {
    ...build(names.webhook, entry(true)),
    ...build(names.internal, entry(false)),
  } as Record<W[number] | I[number], EventEntry>;
}

export type SettingScope = "instance" | "vendor" | "plan";

export interface SettingEntry<S extends z.ZodType = z.ZodType, C extends SettingScope = SettingScope> {
  scope: C;
  schema: S;
  default: z.infer<S>;
  planControlled: boolean;
  readOnly: boolean;
  owner: Owner;
  label: ApiMessage;
  group: ApiMessage;
}

interface SettingOptions {
  label: ApiMessage;
  group: ApiMessage;
  planControlled?: boolean;
  readOnly?: boolean;
}

export function defineSetting<S extends z.ZodType, const C extends SettingScope>(
  owner: Owner,
  scope: C,
  schema: S,
  defaultValue: z.infer<S>,
  options: SettingOptions,
): SettingEntry<S, C> {
  return {
    scope,
    schema,
    default: defaultValue,
    planControlled: options.planControlled ?? false,
    readOnly: options.readOnly ?? false,
    owner,
    label: options.label,
    group: options.group,
  };
}

export { SECONDS } from "./time.ts";

export const intRange = (min: number, max: number) => z.number().int().min(min).max(max);

export const JOB_VENDORS = ["each", "all"] as const;
export type JobVendors = (typeof JOB_VENDORS)[number];

export interface JobEntry {
  owner: Owner;
  cron: string | null;
  singleton: boolean;
  vendors: JobVendors;
}

export const cronJob = (owner: Owner, cron: string, vendors: JobVendors): JobEntry => ({
  owner,
  cron,
  singleton: true,
  vendors,
});
export const eventJob = (owner: Owner, singleton = false): JobEntry => ({
  owner,
  cron: null,
  singleton,
  vendors: "all",
});

export interface ScopeEntry {
  owner: Owner;
}

export function defineScopes<const S extends readonly string[]>(owner: Owner, names: S): Record<S[number], ScopeEntry> {
  return build(names, () => ({ owner }));
}

export const ROLES = ["owner", "admin", "developer", "sales", "support", "viewer", "none"] as const;
export type Role = (typeof ROLES)[number];

export type AccessLevel = "full" | "test" | "read" | "none";

export type PermissionLevels = Record<Exclude<Role, "none">, AccessLevel>;

export interface PermissionEntry {
  owner: Owner;
  roles: PermissionLevels;
}

export const permission = (owner: Owner, roles: PermissionLevels): PermissionEntry => ({ owner, roles });

export const CAPABILITY_LIMIT_KEYS = [
  "resellers",
  "sso.users",
  "environments",
  "brands",
  "floating.licenses",
  "kms.keys",
  "distribution.artifacts",
] as const;
export type CapabilityLimitKey = (typeof CAPABILITY_LIMIT_KEYS)[number];

export interface CapabilityEntry {
  tier: "enterprise" | "cloud";
  scope: "instance" | "vendor";
  owner: Owner;
  limitKey?: CapabilityLimitKey;
}

export interface KeyPrefixEntry {
  prefix: string;
  mode: DocumentMode | null;
  secret: boolean;
  owner: Owner;
}

interface KeyPrefixInput {
  prefix: string;
  mode?: DocumentMode;
  secret?: boolean;
}

export function defineKeyPrefixes<const R extends Record<string, KeyPrefixInput>>(
  owner: Owner,
  inputs: R,
): Record<keyof R & string, KeyPrefixEntry> {
  return build(keysOf(inputs), (name) => {
    const input = inputs[name] as KeyPrefixInput;
    return { prefix: input.prefix, mode: input.mode ?? null, secret: input.secret ?? true, owner };
  });
}

export interface IdPrefixEntry {
  prefix: `${string}_`;
  owner: Owner;
}

export function definePrefixes<const R extends Record<string, `${string}_`>>(
  owner: Owner,
  inputs: R,
): Record<keyof R & string, IdPrefixEntry> {
  return build(keysOf(inputs), (name) => ({ prefix: inputs[name] as `${string}_`, owner }));
}

export const NOTICE_SEVERITIES = ["info", "warning", "critical"] as const;
export type NoticeSeverity = (typeof NOTICE_SEVERITIES)[number];

export const NOTICE_GROUPS = ["licensing", "trust", "integrations", "instance"] as const;
export type NoticeGroup = (typeof NOTICE_GROUPS)[number];

export const NOTICE_GROUP_NAMES: Record<NoticeGroup, ApiMessage> = {
  licensing: defineMessage("Licensing"),
  trust: defineMessage("Keys and certificates"),
  integrations: defineMessage("Integrations"),
  instance: defineMessage("Instance"),
};

export type NoticeAudience =
  | { kind: "permission"; permission: string }
  | { kind: "roles"; roles: readonly Role[] }
  | { kind: "operator" };

export interface NoticeChannels {
  inApp: boolean;
  email: boolean;
}

export type Translate = (message: ApiMessage, values?: Record<string, unknown>) => string;

export interface NoticeRenderInput<D> {
  data: D;
  severity: NoticeSeverity;
  subject: { type: string; ref: string; name: string };
  mode: "test" | "live" | null;
  locale: string;
}

export function formatNoticeDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));
}

export interface NoticeRendered {
  title: string;
  text: string;
  path: string | null;
  fields: { label: string; value: string }[];
}

export interface NoticeEntry<D = unknown> {
  owner: Owner;
  group: NoticeGroup;
  description: ApiMessage;
  severity: NoticeSeverity | readonly [NoticeSeverity, NoticeSeverity];
  audience: NoticeAudience;
  defaults: NoticeChannels;
  mandatory: boolean;
  isDaily: boolean;
  reseller: boolean;
  dataSchema: z.ZodType<D>;
  render(input: NoticeRenderInput<D>, translate: Translate): NoticeRendered;
}

export interface NoticeInput<S extends z.ZodType> {
  group: NoticeGroup;
  description: ApiMessage;
  severity: NoticeSeverity | readonly [NoticeSeverity, NoticeSeverity];
  audience: NoticeAudience;
  defaults: NoticeChannels;
  mandatory?: boolean;
  isDaily?: boolean;
  reseller?: boolean;
  dataSchema: S;
  render(input: NoticeRenderInput<z.infer<S>>, translate: Translate): NoticeRendered;
}

export function notice<S extends z.ZodType>(owner: Owner, input: NoticeInput<S>): NoticeEntry<z.infer<S>> {
  return {
    ...input,
    owner,
    mandatory: input.mandatory ?? false,
    isDaily: input.isDaily ?? false,
    reseller: input.reseller ?? false,
  } as NoticeEntry<z.infer<S>>;
}

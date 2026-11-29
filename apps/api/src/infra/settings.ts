import type { Db, Tx } from "@marquekey/db";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { SETTINGS } from "@marquekey/platform/settings";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";

type Settings = typeof SETTINGS;
export type SettingKey = keyof Settings;
type ScopeOf<K extends SettingKey> = Settings[K]["scope"];
export type InstanceKey = { [K in SettingKey]: ScopeOf<K> extends "instance" ? K : never }[SettingKey];
export type VendorKey = { [K in SettingKey]: ScopeOf<K> extends "vendor" ? K : never }[SettingKey];
export type ValueOf<K extends SettingKey> = z.infer<Settings[K]["schema"]>;

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

export function defaultOf<K extends SettingKey>(key: K): ValueOf<K> {
  return (SETTINGS[key] as { default: unknown }).default as ValueOf<K>;
}

export function storedValue<K extends SettingKey>(
  key: K,
  stored: ReadonlyMap<string, unknown>,
): { value: ValueOf<K>; isDefault: boolean } {
  const result = stored.has(key) ? SETTINGS[key].schema.safeParse(stored.get(key)) : null;
  return result?.success
    ? { value: result.data as ValueOf<K>, isDefault: false }
    : { value: defaultOf(key), isDefault: true };
}

function resolve<K extends SettingKey>(keys: readonly K[], rows: { key: string; value: unknown }[]) {
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  return Object.fromEntries(keys.map((key) => [key, storedValue(key, stored).value])) as { [P in K]: ValueOf<P> };
}

export async function readSettings<const K extends InstanceKey>(
  db: Db | Tx,
  keys: readonly K[],
): Promise<{ [P in K]: ValueOf<P> }> {
  const rows = await db
    .select({ key: instanceSettings.key, value: instanceSettings.value })
    .from(instanceSettings)
    .where(inArray(instanceSettings.key, [...keys]));
  return resolve(keys, rows);
}

export async function instanceSetting<K extends InstanceKey>(db: Db | Tx, key: K): Promise<ValueOf<K>> {
  return (await readSettings(db, [key]))[key];
}

export async function readVendorSettings<const K extends VendorKey>(
  db: Db | Tx,
  vendorId: string,
  keys: readonly K[],
): Promise<{ [P in K]: ValueOf<P> }> {
  const rows = await db
    .select({ key: vendorSettings.key, value: vendorSettings.value })
    .from(vendorSettings)
    .where(and(eq(vendorSettings.vendorId, vendorId), inArray(vendorSettings.key, [...keys])));
  return resolve(keys, rows);
}

export async function vendorSetting<K extends VendorKey>(db: Db | Tx, vendorId: string, key: K): Promise<ValueOf<K>> {
  return (await readVendorSettings(db, vendorId, [key]))[key];
}

export function instanceSettingSql(key: InstanceKey): SQL<unknown> {
  return sql<unknown>`(select ${instanceSettings.value} from ${instanceSettings} where ${instanceSettings.key} = ${key})`;
}

export function instanceSettingOf<K extends InstanceKey>(key: K, raw: unknown): ValueOf<K> {
  return storedValue(key, new Map(raw === null || raw === undefined ? [] : [[key, raw]])).value;
}

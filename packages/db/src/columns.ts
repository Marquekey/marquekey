import { getTableName, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, check, customType, foreignKey, text, timestamp, unique } from "drizzle-orm/pg-core";

export const MODE_PATTERN = "^(test|live|e_[a-z0-9-]{1,20})$";
export const ENCRYPTED_PATTERN = "^(v1|v2\\.[0-9]+)\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$";
export const SHA256_HEX_PATTERN = "^[0-9a-f]{64}$";
export const COMPOSITE_PUBLIC_KEY_PATTERN = "^[A-Za-z0-9_-]+$";
export const COMPOSITE_PUBLIC_KEY_LENGTH = 2646;
export const PREFIXED_PUBLIC_KEY_PATTERN = "^mk_pub_(live|test|dev)_[A-Za-z0-9_-]+$";
const PREFIXED_PUBLIC_KEY_LENGTHS = { dev: 2657, other: 2658 } as const;
const COMPOSITE_ALGORITHM = "mldsa65-ed25519";
const MAX_IDENTIFIER_LENGTH = 63;

type Columns = [AnyPgColumn, ...AnyPgColumn[]];

function literal(value: string): SQL {
  return sql.raw(`'${value.replaceAll("'", "''")}'`);
}

function tableOf(column: AnyPgColumn): string {
  return getTableName(column.table);
}

function identifier(name: string): string {
  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`constraint name ${name} is longer than ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  return name;
}

export function tstz(name: string) {
  return timestamp(name, { withTimezone: true, mode: "date" });
}

export function createdAt() {
  return tstz("created_at").notNull().defaultNow();
}

export function updatedAt() {
  return tstz("updated_at").notNull().defaultNow();
}

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export function vendorRef() {
  return text("vendor_id").notNull();
}

export function productRef() {
  return text("product_id").notNull();
}

export function modeColumn() {
  return text("mode").notNull();
}

export function resellerRef() {
  return text("reseller_id");
}

export function modeCheck(mode: AnyPgColumn, options: { liveAllowed: boolean } = { liveAllowed: true }) {
  const pattern = sql`${mode} ~ ${literal(MODE_PATTERN)}`;
  const condition = options.liveAllowed ? pattern : sql`${pattern} and ${mode} <> 'live'`;
  return check(identifier(`${tableOf(mode)}_mode`), condition);
}

export function tenantKey(t: { id: AnyPgColumn }, ...tenantColumns: Columns) {
  const parts = tenantColumns.map((column) => column.name.replace(/_id$/, ""));
  return unique(identifier(`${tableOf(t.id)}_${parts.join("_")}_tk`)).on(...tenantColumns, t.id);
}

export function tenantFk(columns: Columns, foreignColumns: Columns, name?: string) {
  const [first] = columns;
  const [target] = foreignColumns;
  return foreignKey({
    name: identifier(name ?? `${tableOf(first)}_${tableOf(target)}_fk`),
    columns,
    foreignColumns,
  });
}

export function isOneOf(column: AnyPgColumn, list: readonly [string, ...string[]]) {
  const values = sql.join(
    list.map((value) => literal(value)),
    sql`, `,
  );
  return check(identifier(`${tableOf(column)}_${column.name}_known`), sql`${column} in (${values})`);
}

export function encrypted(name: string) {
  return text(name);
}

export function encryptedCheck(column: AnyPgColumn) {
  return matches(column, ENCRYPTED_PATTERN);
}

export function sha256Hex(name: string) {
  return text(name);
}

export function sha256HexCheck(column: AnyPgColumn) {
  return matches(column, SHA256_HEX_PATTERN);
}

export const AUTH_SEALED_PATTERN = "^(\\$ba\\$[0-9]+\\$)?([0-9a-f]{2}){41,}$";

export function authSealed(name: string) {
  return text(name);
}

export function authSealedCheck(column: AnyPgColumn) {
  return matches(column, AUTH_SEALED_PATTERN);
}

export function matches(column: AnyPgColumn, pattern: string) {
  return check(identifier(`${tableOf(column)}_${column.name}_format`), sql`${column} ~ ${literal(pattern)}`);
}

export function bothOrNeither(first: AnyPgColumn, second: AnyPgColumn) {
  return check(
    identifier(`${tableOf(first)}_${first.name}_${second.name}`),
    sql`(${first} is null) = (${second} is null)`,
  );
}

export function expiresAfterCreation(expiresAt: AnyPgColumn, createdAt: AnyPgColumn) {
  return check(identifier(`${tableOf(expiresAt)}_expires_after_creation`), sql`${expiresAt} > ${createdAt}`);
}

export function resellerProductIdsCheck(
  resellerId: AnyPgColumn,
  resellerProductId: AnyPgColumn,
  productIds: AnyPgColumn,
) {
  return check(
    identifier(`${tableOf(resellerId)}_reseller_product_ids`),
    sql`${resellerId} is null or ${productIds} is not distinct from array[${resellerProductId}]`,
  );
}

export function resellerScope() {
  return text("reseller_scope").notNull().generatedAlwaysAs(sql`coalesce("reseller_id", '')`);
}

export function compositePublicKeyCheck(column: AnyPgColumn) {
  return check(
    identifier(`${tableOf(column)}_${column.name}_format`),
    sql`${column} ~ ${literal(COMPOSITE_PUBLIC_KEY_PATTERN)} and char_length(${column}) = ${sql.raw(String(COMPOSITE_PUBLIC_KEY_LENGTH))}`,
  );
}

export function prefixedPublicKeyCheck(column: AnyPgColumn) {
  const { dev, other } = PREFIXED_PUBLIC_KEY_LENGTHS;
  return check(
    identifier(`${tableOf(column)}_${column.name}_format`),
    sql`${column} ~ ${literal(PREFIXED_PUBLIC_KEY_PATTERN)} and char_length(${column}) = case when starts_with(${column}, 'mk_pub_dev_') then ${sql.raw(String(dev))} else ${sql.raw(String(other))} end`,
  );
}

export function publicKeyKid(publicKey: string, options: { prefixed: boolean }) {
  const column = `"${publicKey}"`;
  const bare = options.prefixed ? `regexp_replace(${column}, '^mk_pub_[a-z]+_', '')` : column;
  const jwk = `('{"alg":"${COMPOSITE_ALGORITHM}","kty":"AKP","pub":"' || ${bare} || '"}')::bytea`;
  return text("kid")
    .notNull()
    .generatedAlwaysAs(sql.raw(`rtrim(translate(encode(sha256(${jwk}), 'base64'), '+/', '-_'), '=')`));
}

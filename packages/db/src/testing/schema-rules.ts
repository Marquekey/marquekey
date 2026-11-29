import type { Sql } from "postgres";
import { AUTH_SEALED_PATTERN, ENCRYPTED_PATTERN, MODE_PATTERN, SHA256_HEX_PATTERN } from "../columns.ts";
import { DIGEST_COLUMNS, type DigestColumns } from "../digest-columns.ts";
import {
  ACTIVATION_COLUMNS,
  ID_COLUMN_EXCEPTIONS,
  ID_COLUMN_TARGETS,
  INSTANCE_TABLES,
  MIXED_TABLES,
  type MixedTable,
  PARTITIONED_TABLES,
  TENANT_ROOT_TABLES,
} from "../schema.exceptions.ts";
import { SECRET_COLUMNS, type SecretColumnKind, type SecretColumns } from "../secret-columns.ts";

export type SchemaRule = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type SchemaViolation = { rule: SchemaRule; message: string };

type ForeignKey = { name: string; columns: string[]; target: string; targetColumns: string[] };

type Table = {
  name: string;
  partitioned: boolean;
  columns: Map<string, { notNull: boolean }>;
  foreignKeys: ForeignKey[];
  checks: { columns: string[]; definition: string }[];
  uniques: string[][];
};

type Queryable = { unsafe: Sql["unsafe"] };

const TENANT_COLUMNS = ["vendor_id", "product_id", "mode"] as const;
const NOT_NULL_FK_MEMBERS = ["vendor_id", "product_id", "mode", "reseller_id"] as const;
const MODE_CHECKS = [
  `CHECK ((mode ~ '${MODE_PATTERN}'::text))`,
  `CHECK (((mode ~ '${MODE_PATTERN}'::text) AND (mode <> 'live'::text)))`,
];
const SECRET_PATTERNS: Record<SecretColumnKind, { pattern: string; helper: string }> = {
  encrypted: { pattern: ENCRYPTED_PATTERN, helper: "encryptedCheck" },
  hash: { pattern: SHA256_HEX_PATTERN, helper: "sha256HexCheck" },
  authSealed: { pattern: AUTH_SEALED_PATTERN, helper: "authSealedCheck" },
};

type Exceptions = {
  secretColumns: SecretColumns;
  digestColumns: DigestColumns;
  mixedTables: Readonly<Record<string, MixedTable>>;
};
const SECRET_SUFFIX = /_(enc|hash|secret)$/;
const ID_COLUMN = /^(.+)_id$/;

async function loadTables(sql: Queryable): Promise<Map<string, Table>> {
  const tables = new Map<string, Table>();
  const rows = await sql.unsafe<{ name: string; kind: string }[]>(
    `select c.relname::text as name, c.relkind::text as kind
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition`,
  );
  for (const row of rows) {
    tables.set(row.name, {
      name: row.name,
      partitioned: row.kind === "p",
      columns: new Map(),
      foreignKeys: [],
      checks: [],
      uniques: [],
    });
  }
  const columns = await sql.unsafe<{ table: string; name: string; not_null: boolean }[]>(
    `select c.relname::text as table, a.attname::text as name, a.attnotnull as not_null
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped`,
  );
  for (const column of columns) {
    tables.get(column.table)?.columns.set(column.name, { notNull: column.not_null });
  }
  const constraints = await sql.unsafe<
    {
      table: string;
      name: string;
      type: string;
      columns: string[];
      target: string | null;
      target_columns: string[];
      definition: string;
    }[]
  >(
    `select c.relname::text as table, con.conname::text as name, con.contype::text as type,
            array(select a.attname::text from unnest(con.conkey) with ordinality k(attnum, position)
                    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
                   order by k.position) as columns,
            f.relname::text as target,
            array(select a.attname::text from unnest(con.confkey) with ordinality k(attnum, position)
                    join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum
                   order by k.position) as target_columns,
            pg_get_constraintdef(con.oid) as definition
       from pg_constraint con
       join pg_class c on c.oid = con.conrelid
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_class f on f.oid = con.confrelid
      where n.nspname = 'public' and con.contype in ('f', 'c') and con.conparentid = 0`,
  );
  for (const constraint of constraints) {
    const table = tables.get(constraint.table);
    if (!table) {
      continue;
    }
    if (constraint.type === "f" && constraint.target) {
      table.foreignKeys.push({
        name: constraint.name,
        columns: constraint.columns,
        target: constraint.target,
        targetColumns: constraint.target_columns,
      });
    }
    if (constraint.type === "c") {
      table.checks.push({ columns: constraint.columns, definition: constraint.definition });
    }
  }
  const uniques = await sql.unsafe<{ table: string; columns: string[] }[]>(
    `select c.relname::text as table,
            array(select a.attname::text from unnest(i.indkey::int2[]) with ordinality k(attnum, position)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
                   order by k.position) as columns
       from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and i.indisunique and i.indpred is null and i.indexprs is null`,
  );
  for (const unique of uniques) {
    tables.get(unique.table)?.uniques.push(unique.columns);
  }
  return tables;
}

function isTenantExempt(table: Table, exceptions: Exceptions): boolean {
  return table.name in INSTANCE_TABLES || table.name in TENANT_ROOT_TABLES || table.name in exceptions.mixedTables;
}

function nullabilityTied(table: Table, column: string, exceptions: Exceptions): boolean {
  const nullIn = new RegExp(`\\b${column} IS (NOT )?NULL\\b`);
  return (
    (exceptions.mixedTables[table.name]?.columns.includes(column) ?? false) &&
    table.checks.some((check) => check.columns.includes(column) && nullIn.test(check.definition))
  );
}

function matchesException(table: string, column: string): boolean {
  return Object.keys(ID_COLUMN_EXCEPTIONS).some((pattern) => {
    const expression = pattern.replaceAll(".", "\\.").replaceAll("*", "[a-z0-9_]*");
    return new RegExp(`^${expression}$`).test(`${table}.${column}`);
  });
}

function sharedTenantColumns(table: Table, target: Table): string[] {
  return TENANT_COLUMNS.filter((column) => table.columns.has(column) && target.columns.has(column));
}

function pairsOf(foreignKey: ForeignKey): Set<string> {
  return new Set(foreignKey.columns.map((column, index) => `${column}>${foreignKey.targetColumns[index]}`));
}

function idColumnTarget(tables: Map<string, Table>, prefix: string): Table | undefined {
  const mapped = ID_COLUMN_TARGETS[prefix];
  const candidates = mapped ? [mapped] : [`${prefix}s`, `${prefix}es`, `${prefix.replace(/y$/, "i")}es`];
  return candidates.map((name) => tables.get(name)).find((table) => table?.columns.has("id"));
}

function checkVendorColumn(table: Table, exceptions: Exceptions): SchemaViolation[] {
  const vendor = table.columns.get("vendor_id");
  if (table.name in INSTANCE_TABLES || table.name in TENANT_ROOT_TABLES || vendor?.notNull) {
    return [];
  }
  if (!(table.name in exceptions.mixedTables)) {
    return [{ rule: 1, message: `${table.name} has no vendor_id not null and is not an instance table` }];
  }
  if (vendor && nullabilityTied(table, "vendor_id", exceptions)) {
    return [];
  }
  return [{ rule: 1, message: `${table.name} is mixed but has no vendor_id with a check that ties when it is null` }];
}

function checkForeignKeyTenancy(table: Table, tables: Map<string, Table>, exceptions: Exceptions): SchemaViolation[] {
  return table.foreignKeys.flatMap((foreignKey) => {
    const target = tables.get(foreignKey.target);
    if (!target) {
      return [];
    }
    const pairs = pairsOf(foreignKey);
    const missing = sharedTenantColumns(table, target).filter((column) => !pairs.has(`${column}>${column}`));
    const nullable = NOT_NULL_FK_MEMBERS.filter(
      (column) =>
        pairs.has(`${column}>${column}`) &&
        !table.columns.get(column)?.notNull &&
        !nullabilityTied(table, column, exceptions),
    );
    return [
      ...(missing.length > 0
        ? [
            {
              rule: 2 as const,
              message: `${table.name}.${foreignKey.name} to ${target.name} leaves out ${missing.join(", ")}`,
            },
          ]
        : []),
      ...nullable.map((column) => ({
        rule: 2 as const,
        message: `${table.name}.${foreignKey.name} has nullable ${column} without a mixed entry and a check that ties it`,
      })),
    ];
  });
}

function checkModeColumn(table: Table): SchemaViolation[] {
  if (!table.columns.has("mode")) {
    return [];
  }
  const checked = table.checks.some((check) => MODE_CHECKS.includes(check.definition));
  return checked ? [] : [{ rule: 3, message: `${table.name}.mode has no modeCheck` }];
}

function checkSecretColumns(
  tables: Map<string, Table>,
  secretColumns: SecretColumns,
  digestColumns: DigestColumns,
): SchemaViolation[] {
  const entries: [string, SecretColumnKind | "digest"][] = [
    ...Object.entries(secretColumns),
    ...digestColumns.map((key): [string, "digest"] => [key, "digest"]),
  ];
  const registered = entries.flatMap(([key, kind]): SchemaViolation[] => {
    const [tableName = "", column = ""] = key.split(".");
    const table = tables.get(tableName);
    const registry = kind === "digest" ? "DIGEST_COLUMNS" : "SECRET_COLUMNS";
    if (!table?.columns.has(column)) {
      return [{ rule: 4, message: `${key} is in ${registry} but does not exist` }];
    }
    const { pattern, helper } = kind === "digest" ? SECRET_PATTERNS.hash : SECRET_PATTERNS[kind];
    const definition = `CHECK ((${column} ~ '${pattern}'::text))`;
    if (table.checks.some((check) => check.definition === definition)) {
      return [];
    }
    return [{ rule: 4, message: `${key} has no ${helper}` }];
  });
  const unregistered = [...tables.values()].flatMap((table) =>
    [...table.columns.keys()]
      .filter((column) => SECRET_SUFFIX.test(column))
      .filter((column) => !(`${table.name}.${column}` in secretColumns))
      .filter((column) => !digestColumns.includes(`${table.name}.${column}`))
      .map(
        (column): SchemaViolation => ({
          rule: 4,
          message: `${table.name}.${column} is not in SECRET_COLUMNS or DIGEST_COLUMNS`,
        }),
      ),
  );
  return [...registered, ...unregistered];
}

function checkActivationColumns(tables: Map<string, Table>): SchemaViolation[] {
  const activations = tables.get("activations");
  if (!activations) {
    return [];
  }
  return [...activations.columns.keys()]
    .filter((column) => !ACTIVATION_COLUMNS.includes(column))
    .map((column) => ({ rule: 5, message: `activations.${column} is outside the closed list of spec 01, 6.4` }));
}

function checkPartitionsAndTenantKey(table: Table, exceptions: Exceptions): SchemaViolation[] {
  if (table.name in PARTITIONED_TABLES && !table.partitioned) {
    return [{ rule: 6, message: `${table.name} must be partitioned` }];
  }
  if (
    table.partitioned ||
    isTenantExempt(table, exceptions) ||
    !table.columns.has("id") ||
    !table.columns.has("vendor_id")
  ) {
    return [];
  }
  const key = [...TENANT_COLUMNS.filter((column) => table.columns.has(column)), "id"];
  const hasKey = table.uniques.some(
    (columns) => columns.length === key.length && key.every((column) => columns.includes(column)),
  );
  return hasKey ? [] : [{ rule: 6, message: `${table.name} has no tenant key unique on (${key.join(", ")})` }];
}

const USER_REFERENCE = /^(user_id|.+_by)$/;
const KID_REFERENCE = /^.+_kid$/;

function referenceOf(table: Table, column: string, tables: Map<string, Table>) {
  if (USER_REFERENCE.test(column)) {
    const isTenant = table.columns.get("vendor_id")?.notNull === true && table.name !== "memberships";
    return isTenant
      ? { target: tables.get("memberships"), required: ["vendor_id>vendor_id", `${column}>user_id`] }
      : { target: tables.get("users"), required: [`${column}>id`] };
  }
  const prefix = KID_REFERENCE.test(column) ? null : ID_COLUMN.exec(column)?.[1];
  const target = prefix ? idColumnTarget(tables, prefix) : tables.get("issuer_keys");
  if (!target) {
    return { target, required: [] };
  }
  const key = prefix ? "id" : "kid";
  return {
    target,
    required: [`${column}>${key}`, ...sharedTenantColumns(table, target).map((shared) => `${shared}>${shared}`)],
  };
}

function checkIdColumns(table: Table, tables: Map<string, Table>): SchemaViolation[] {
  return [...table.columns.keys()].flatMap((column) => {
    const isReference = ID_COLUMN.test(column) || USER_REFERENCE.test(column) || KID_REFERENCE.test(column);
    if (!isReference || matchesException(table.name, column)) {
      return [];
    }
    const { target, required } = referenceOf(table, column, tables);
    if (!target) {
      return [{ rule: 7, message: `${table.name}.${column} has no target table and is not in schema.exceptions.ts` }];
    }
    const covered = table.foreignKeys.some((foreignKey) => {
      const pairs = pairsOf(foreignKey);
      return foreignKey.target === target.name && required.every((pair) => pairs.has(pair));
    });
    if (covered) {
      return [];
    }
    const expected = required.map((pair) => pair.split(">")[0]).join(", ");
    return [{ rule: 7, message: `${table.name}.${column} has no foreign key (${expected}) to ${target.name}` }];
  });
}

export async function findSchemaViolations(
  sql: Queryable,
  options: Partial<Exceptions> = {},
): Promise<SchemaViolation[]> {
  const exceptions: Exceptions = {
    secretColumns: options.secretColumns ?? SECRET_COLUMNS,
    digestColumns: options.digestColumns ?? DIGEST_COLUMNS,
    mixedTables: options.mixedTables ?? MIXED_TABLES,
  };
  const tables = await loadTables(sql);
  const perTable = [...tables.values()].flatMap((table) => [
    ...checkVendorColumn(table, exceptions),
    ...checkForeignKeyTenancy(table, tables, exceptions),
    ...checkModeColumn(table),
    ...checkPartitionsAndTenantKey(table, exceptions),
    ...checkIdColumns(table, tables),
  ]);
  return [
    ...perTable,
    ...checkSecretColumns(tables, exceptions.secretColumns, exceptions.digestColumns),
    ...checkActivationColumns(tables),
  ].sort((a, b) => a.rule - b.rule || a.message.localeCompare(b.message));
}

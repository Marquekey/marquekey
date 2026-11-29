import { hashLicenseKey } from "@marquekey/platform/secrets";
import { isCatalogKey } from "../catalog/catalog.keys.ts";
import type { ImportBlocker } from "./cloud-data.import.report.ts";
import {
  type Draft,
  rowIssue,
  type Snapshot,
  type SnapshotCustomer,
  type SnapshotLicense,
} from "./cloud-data.import.snapshot.ts";

const CSV_COLUMNS = [
  "customer_name",
  "customer_ref",
  "contact_emails",
  "plan",
  "expires_at",
  "status",
  "max_activations",
  "features_add",
  "license_key",
] as const;

const REQUIRED = ["customer_name", "plan"] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_ACTIVATIONS = 1_000_000;
const KEY_MIN = 8;
const KEY_MAX = 256;
const NAME_MAX = 200;
const REF_MAX = 200;
const STATUSES = ["active", "suspended", "revoked"] as const;

export function csvTemplate(): string {
  return [
    CSV_COLUMNS.join(","),
    'Acme Inc,acme,"ops@acme.example;cto@acme.example",pro,2027-12-31,active,5,reports;audit,',
    "Globex,,billing@globex.example,starter,,active,,,",
    "",
  ].join("\n");
}

function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string;
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") {
        index += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function list(value: string): string[] {
  return value
    .split(/[;\s]+/)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

interface RowContext {
  header: string[];
  cells: string[];
  line: number;
  issues: ImportBlocker[];
}

function cellOf(context: RowContext, name: string): string {
  return (context.cells[context.header.indexOf(name)] ?? "").trim();
}

function reject(context: RowContext, field: string, detail: string) {
  context.issues.push(rowIssue("licenses", detail, { line: context.line, field }));
}

function checkText(context: RowContext, field: string, max: number, required: boolean) {
  const value = cellOf(context, field);
  if (value === "" && required) {
    reject(context, field, "missing_value");
  } else if (value.length > max) {
    reject(context, field, "too_long");
  }
  return value;
}

function dateOf(context: RowContext): string | null {
  const value = cellOf(context, "expires_at");
  if (value === "") {
    return null;
  }
  const at = new Date(value);
  if (!DATE.test(value) || Number.isNaN(at.getTime())) {
    reject(context, "expires_at", "invalid_value");
    return null;
  }
  return at.toISOString();
}

function activationsOf(context: RowContext): number | null {
  const value = cellOf(context, "max_activations");
  if (value === "") {
    return null;
  }
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > MAX_ACTIVATIONS) {
    reject(context, "max_activations", "invalid_value");
    return null;
  }
  return count;
}

function keyHashOf(context: RowContext, seen: Set<string>): string | null {
  const key = cellOf(context, "license_key");
  if (key === "") {
    return null;
  }
  if (key.length < KEY_MIN || key.length > KEY_MAX) {
    reject(context, "license_key", "invalid_value");
    return null;
  }
  const hash = hashLicenseKey(key);
  if (seen.has(hash)) {
    reject(context, "license_key", "duplicate_key");
  }
  seen.add(hash);
  return hash;
}

function headerIssues(header: string[]): ImportBlocker[] {
  const unknown = header.filter((name) => !(CSV_COLUMNS as readonly string[]).includes(name));
  const missing = REQUIRED.filter((name) => !header.includes(name));
  return [
    ...unknown.map(
      (name): ImportBlocker => ({ code: "file_invalid", detail: "unknown_column", field: name.slice(0, 60) }),
    ),
    ...missing.map((name): ImportBlocker => ({ code: "file_invalid", detail: "missing_column", field: name })),
  ];
}

function rowOf(context: RowContext, seenKeys: Set<string>) {
  const name = checkText(context, "customer_name", NAME_MAX, true);
  const ref = checkText(context, "customer_ref", REF_MAX, false);
  const plan = checkText(context, "plan", REF_MAX, true);
  const emails = list(cellOf(context, "contact_emails"));
  if (emails.some((email) => !EMAIL.test(email))) {
    reject(context, "contact_emails", "invalid_value");
  }
  const status = (cellOf(context, "status") || "active").toLowerCase();
  if (!(STATUSES as readonly string[]).includes(status)) {
    reject(context, "status", "invalid_value");
  }
  const featuresAdd = list(cellOf(context, "features_add"));
  if (featuresAdd.some((key) => !isCatalogKey(key))) {
    reject(context, "features_add", "invalid_value");
  }
  const license: SnapshotLicense = {
    line: context.line,
    ref: null,
    productRef: "target",
    planSlug: plan,
    customerKey: ref === "" ? `name:${name.toLowerCase()}` : `ref:${ref}`,
    status: status as SnapshotLicense["status"],
    expiresAt: dateOf(context),
    keyHash: keyHashOf(context, seenKeys),
    maxActivations: activationsOf(context),
    featuresAdd: [...new Set(featuresAdd)],
  };
  return { license, name, ref, emails };
}

export function parseCsv(text: string, input: { productId: string }): Draft {
  const snapshot: Snapshot = {
    v: 1,
    source: "csv",
    targetProductId: input.productId,
    products: [],
    features: [],
    plans: [],
    customers: [],
    licenses: [],
    warnings: {},
  };
  const table = readCsv(text);
  const header = (table[0] ?? []).map((name) => name.trim().toLowerCase());
  if (header.every((name) => name === "")) {
    return { snapshot, issues: [{ code: "file_invalid", detail: "empty_file" }] };
  }
  const issues = headerIssues(header);
  if (issues.length > 0) {
    return { snapshot, issues };
  }
  const customers = new Map<string, SnapshotCustomer>();
  const seenKeys = new Set<string>();
  table.slice(1).forEach((cells, offset) => {
    if (cells.every((cell) => cell.trim() === "")) {
      return;
    }
    const { license, name, ref, emails } = rowOf({ header, cells, line: offset + 2, issues }, seenKeys);
    const known = customers.get(license.customerKey) ?? {
      key: license.customerKey,
      externalRef: ref === "" ? null : ref,
      name,
      contacts: [],
    };
    for (const email of emails) {
      if (!known.contacts.some((contact) => contact.email.toLowerCase() === email.toLowerCase())) {
        known.contacts.push({ email, name: null });
      }
    }
    customers.set(license.customerKey, known);
    snapshot.licenses.push(license);
  });
  if (snapshot.licenses.length === 0) {
    issues.push({ code: "file_invalid", detail: "no_rows" });
  }
  snapshot.customers = [...customers.values()];
  return { snapshot, issues };
}

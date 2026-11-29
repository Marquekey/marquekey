import { createWriteStream } from "node:fs";
import { mkdir, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createDb } from "@marquekey/db";
import { type DataScope, dataImports } from "@marquekey/db/cloud-data";
import { licenses } from "@marquekey/db/licenses";
import { API_ROLE } from "@marquekey/db/rls";
import { stripeConnections } from "@marquekey/db/stripe";
import { schemaVersion } from "@marquekey/db/tables";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { daysBefore } from "@marquekey/platform/time";
import { and, count, eq, isNull, lte, type SQL, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { deriveImportedPalettes, importedBrandAssetCheck, importedBrandCheck } from "../brand/brand.import.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { isPlanEnforced, planUsageOf } from "../cloud-plans/cloud-plans.limits.ts";
import { appliedPlanOf, planQuotaOf } from "../cloud-plans/cloud-plans.service.ts";
import { importedTemplateCheck } from "../email-templates/email-templates.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, isForeignKeyViolation, isUniqueViolation } from "../infra/errors.ts";
import { vendorSourceUrl } from "../infra/host-routing.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { importedStoreSettingsCheck } from "../store-settings/store-settings.import.ts";
import { importedTextCheck } from "../text-overrides/text-overrides.service.ts";
import { ArchiveError, type OpenedArchive, type OpeningKey, openArchive, rowOf } from "./cloud-data.archive.ts";
import { dataFiles, discardFile } from "./cloud-data.files.ts";
import { parseCsv } from "./cloud-data.import.csv.ts";
import {
  countGateUnits,
  emptyGateUnits,
  type GateUnits,
  gateBlockers,
  lockGatedUnits,
} from "./cloud-data.import.gates.ts";
import { fetchKeygen, KEYGEN_DEFAULT_URL, keygenDraft, readKeygenFile } from "./cloud-data.import.keygen.ts";
import {
  emptyReport,
  type ImportBlocker,
  type ImportReport,
  importInvalid,
  importNotFound,
} from "./cloud-data.import.report.ts";
import {
  applyTabularImport,
  type Draft,
  dropSnapshot,
  lockReadyImport,
  type Snapshot,
  saveSnapshot,
  validateSnapshot,
} from "./cloud-data.import.snapshot.ts";
import { type ImportRow, importKey, importView, openingKeyOf, workDirectory } from "./cloud-data.service.ts";
import { type ImportPlan, importPlans, NOT_IMPORTED, portableTables } from "./cloud-data.tables.ts";

export type { ImportBlocker, ImportReport };

const INSERT_BATCH = 500;
const CONFLICT_CHECK_BATCH = 1_000;
const MAX_REPORTED_CONFLICTS = 20;
const MAX_REPORTED_ROW_ISSUES = 20;
const UPLOAD_WINDOW_SECONDS = 3_600;
const UNPACK_LOCK = "data_imports:unpack";
const IMPORTS_ORDER = { sort: dataImports.createdAt, id: dataImports.id, direction: "desc" } as const;

type Row = Record<string, unknown>;
type StripeMapping = Record<"test" | "live", string | null>;

function isInScope(mode: unknown, scope: DataScope) {
  if (scope === "both" || mode === null || mode === undefined) {
    return true;
  }
  return scope === "live" ? mode === "live" : mode !== "live";
}

function stripeModeOf(mode: unknown): "test" | "live" {
  return mode === "live" ? "live" : "test";
}

async function stripeMappingOf(db: Deps["db"], vendorId: string): Promise<StripeMapping> {
  const rows = await db
    .select({ id: stripeConnections.id, mode: stripeConnections.mode })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.vendorId, vendorId),
        eq(stripeConnections.status, "active"),
        isNull(stripeConnections.resellerId),
      ),
    );
  return {
    test: rows.find((row) => row.mode === "test")?.id ?? null,
    live: rows.find((row) => row.mode === "live")?.id ?? null,
  };
}

async function hasLiveLicenses(db: Deps["db"], vendorId: string) {
  const [found] = await db
    .select({ id: licenses.id })
    .from(licenses)
    .where(and(eq(licenses.vendorId, vendorId), eq(licenses.mode, "live")))
    .limit(1);
  return found !== undefined;
}

interface ImportContext {
  vendorId: string;
  scope: DataScope;
  mapping: StripeMapping;
  srcUrl: string | null;
}

function prepareRow(plan: ImportPlan, raw: Row, context: ImportContext): Row | null {
  if (plan.table.hasMode && !isInScope(raw.mode, context.scope)) {
    return null;
  }
  if (plan.table.name === "orders" && raw.provider_id != null) {
    return null;
  }
  const row: Row = { ...raw, vendor_id: context.vendorId };
  for (const column of plan.nulledColumns) {
    row[column] = null;
  }
  if (plan.table.name === "license_commercial" && raw.provider_id != null) {
    row.channel = "sales";
  }
  const stripe = plan.stripeColumn;
  if (stripe && row[stripe.name] !== null && row[stripe.name] !== undefined) {
    const mapped = context.mapping[stripeModeOf(row.mode)];
    if (mapped === null && !stripe.isNullable) {
      return null;
    }
    row[stripe.name] = mapped;
  }
  if (plan.table.name === "products") {
    row.src_url = context.srcUrl;
  }
  return row;
}

async function existingIds(db: Deps["db"], table: string, ids: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (let start = 0; start < ids.length; start += CONFLICT_CHECK_BATCH) {
    const batch = ids.slice(start, start + CONFLICT_CHECK_BATCH);
    const rows = await db.execute<{ id: string }>(
      sql`select id from ${sql.identifier(table)} where id in (${sql.join(
        batch.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    found.push(...rows.map((row) => row.id));
  }
  return found;
}

type RowCheck = (row: Row) => string | null;

async function rowChecksOf(deps: Deps, vendorId: string): Promise<Record<string, RowCheck>> {
  return {
    email_templates: await importedTemplateCheck(deps.db),
    text_overrides: await importedTextCheck(deps.db),
    brands: importedBrandCheck(),
    brand_assets: await importedBrandAssetCheck(deps.db),
    store_settings: await importedStoreSettingsCheck(deps.db, vendorId),
  };
}

async function assertImportWithinPlan(tx: Tx, vendorId: string, now: Date) {
  if (!(await isPlanEnforced(tx))) {
    return;
  }
  const plan = await appliedPlanOf(tx, vendorId, now);
  const usage = await planUsageOf(tx, vendorId, now);
  const limits = [
    { limit: "products", max: plan?.maxProducts ?? 0, used: usage.products },
    { limit: "activeLicenses", max: plan?.maxActiveLicenses ?? 0, used: usage.activeLicenses },
  ];
  const exceeded = limits.find((item) => item.used > item.max);
  if (exceeded) {
    throw new AppError(
      "plan_limit_reached",
      defineMessage("the plan of this vendor allows {max} for {limit}"),
      { max: exceeded.max, limit: exceeded.limit },
      { limit: exceeded.limit, max: exceeded.max },
    );
  }
}

interface Analysis {
  report: ImportReport;
  mapping: StripeMapping;
  srcUrl: string | null;
  plans: ImportPlan[];
  units: GateUnits;
}

async function scanTable(
  archive: OpenedArchive,
  plan: ImportPlan,
  context: ImportContext,
  validation: { check: RowCheck | undefined; issues: ImportBlocker[]; units: GateUnits; at: Date },
) {
  const counted = { rows: 0, skipped: 0 };
  const ids: string[] = [];
  const hasIdKey = plan.table.primaryKey.join(",") === "id";
  let liveWithoutStripe = 0;
  for await (const line of archive.lines(plan.table.name)) {
    const raw = rowOf(line);
    const row = prepareRow(plan, raw, context);
    if (row === null) {
      counted.skipped += 1;
      liveWithoutStripe += raw.mode === "live" && context.scope !== "test" && raw.provider_id == null ? 1 : 0;
      continue;
    }
    counted.rows += 1;
    countGateUnits(validation.units, plan.table.name, row, validation.at);
    const issue = validation.check?.(row) ?? null;
    if (issue !== null && validation.issues.length < MAX_REPORTED_ROW_ISSUES) {
      validation.issues.push({ code: "row_invalid", table: plan.table.name, detail: issue });
    }
    if (hasIdKey) {
      ids.push(String(row.id));
    }
  }
  return { counted, ids, liveWithoutStripe };
}

async function analyze(
  deps: Deps,
  archive: OpenedArchive,
  input: { vendorId: string; scope: DataScope },
): Promise<Analysis> {
  const { manifest } = archive;
  const report: ImportReport = {
    ...emptyReport(),
    exportId: manifest.exportId,
    sourceVendor: manifest.vendorSlug,
    schemaVersion: manifest.schemaVersion,
    notImported: Object.fromEntries(
      Object.entries(manifest.tables)
        .filter(([table]) => Object.hasOwn(NOT_IMPORTED, table))
        .map(([table, entry]) => [table, { rows: entry.rows, reason: NOT_IMPORTED[table] ?? "" }]),
    ),
  };
  const plans = importPlans(await portableTables());
  const context: ImportContext = {
    ...input,
    mapping: await stripeMappingOf(deps.db, input.vendorId),
    srcUrl: await vendorSourceUrl(deps.db, input.vendorId),
  };
  if (manifest.schemaVersion > schemaVersion()) {
    report.blockers.push({ code: "newer_version" });
  }
  let liveWithoutStripe = 0;
  const checks = await rowChecksOf(deps, input.vendorId);
  const issues: ImportBlocker[] = [];
  const units = emptyGateUnits();
  const at = deps.now();
  for (const plan of plans.filter((item) => Object.hasOwn(manifest.tables, item.table.name))) {
    const scanned = await scanTable(archive, plan, context, { check: checks[plan.table.name], issues, units, at });
    liveWithoutStripe += scanned.liveWithoutStripe;
    report.tables[plan.table.name] = scanned.counted;
    const conflicts = await existingIds(deps.db, plan.table.name, scanned.ids);
    if (conflicts.length > 0) {
      report.blockers.push({
        code: "id_conflict",
        table: plan.table.name,
        ids: conflicts.slice(0, MAX_REPORTED_CONFLICTS),
      });
    }
  }
  report.blockers.push(...issues);
  if (liveWithoutStripe > 0) {
    report.blockers.push({ code: "stripe_not_connected", rows: liveWithoutStripe });
  }
  if (await hasLiveLicenses(deps.db, input.vendorId)) {
    report.blockers.push({ code: "has_live_licenses" });
  }
  report.blockers.push(...(await gateBlockers(deps, input.vendorId, report, units)));
  const total = Object.values(report.tables).reduce((sum, table) => sum + table.rows, 0);
  const isCloud = (await instanceSetting(deps.db, "instance.profile")) === "cloud";
  const cap = isCloud ? await planQuotaOf(deps.db, input.vendorId, "quotas.importRowsPerJob", deps.now()) : null;
  if (cap !== null && total > cap) {
    report.blockers.push({ code: "too_many_rows", rows: cap });
  }
  return { report, mapping: context.mapping, srcUrl: context.srcUrl, plans, units };
}

export async function withUnpackSlot<T>(deps: Deps, work: () => Promise<T>): Promise<T> {
  const slots = await instanceSetting(deps.db, "dataImports.maxConcurrent");
  const holder = createDb(deps.config.DATABASE_URL, {
    max: 1,
    applicationName: "marquekey-unpack",
    ...(deps.rowLevelSecurity ? { role: API_ROLE } : {}),
  });
  try {
    return await holder.db.transaction(async (tx) => {
      await tx.execute(sql`set local idle_in_transaction_session_timeout = 0`);
      for (let slot = 0; slot < slots; slot += 1) {
        const [row] = await tx.execute<{ taken: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtext(${UNPACK_LOCK}), ${slot}) as taken`,
        );
        if (row?.taken) {
          return work();
        }
      }
      throw new AppError(
        "imports_busy",
        defineMessage("too many imports are being unpacked; try again in a few minutes"),
      );
    });
  } finally {
    await holder.close();
  }
}

async function withOpenArchive<T>(
  deps: Deps,
  input: { vendorId: string; importId: string; key: OpeningKey },
  work: (archive: OpenedArchive) => Promise<T>,
): Promise<T | ArchiveError> {
  return withUnpackSlot(deps, async () => {
    const directory = workDirectory(deps, input.vendorId, input.importId);
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const leaseMinutes = await instanceSetting(deps.db, "dataExports.leaseMinutes");
    const keepAlive = setInterval(() => {
      const now = deps.now();
      utimes(directory, now, now).catch(() => undefined);
    }, leaseMinutes * 15_000);
    try {
      const megabytes = await instanceSetting(deps.db, "dataImports.maxUncompressedMegabytes");
      const source = join(directory, "import.age");
      const file = await (await dataFiles(deps)).open(importKey(input.vendorId, input.importId));
      if (!file) {
        return new ArchiveError("the file of the import is gone");
      }
      await pipeline(Readable.fromWeb(file.stream as never), createWriteStream(source, { mode: 0o600 }));
      const archive = await openArchive(source, input.key, directory, {
        maxBytes: megabytes * 1024 * 1024,
      });
      return await work(archive);
    } catch (error) {
      if (error instanceof ArchiveError) {
        return error;
      }
      throw error;
    } finally {
      clearInterval(keepAlive);
      await rm(directory, { recursive: true, force: true });
    }
  });
}

function keyOf(input: { passphrase?: string | undefined; identity?: string | undefined }): OpeningKey {
  const key = openingKeyOf(input);
  if (!key) {
    throw new AppError("invalid_request", defineMessage("send the passphrase or the age identity of the export"));
  }
  return key;
}

interface ImportInput {
  source: "marquekey" | "csv" | "keygen";
  scope: DataScope;
  file?: Uint8Array | undefined;
  productId?: string | undefined;
  passphrase?: string | undefined;
  identity?: string | undefined;
  keygenUrl?: string | undefined;
  keygenAccount?: string | undefined;
  keygenToken?: string | undefined;
}

async function storeImport(
  deps: Deps,
  principal: Principal,
  stored: {
    id: string;
    source: ImportInput["source"];
    scope: DataScope;
    report: ImportReport;
    mapping: Record<string, unknown> | null;
    at: Date;
  },
) {
  const isValid = stored.report.blockers.length === 0;
  const row = await deps.db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(dataImports)
      .values({
        id: stored.id,
        vendorId: principal.vendorId,
        source: stored.source,
        scope: stored.scope,
        status: isValid ? "ready" : "failed",
        report: stored.report as unknown as Record<string, unknown>,
        mapping: stored.mapping,
        createdBy: principal.userId,
        createdAt: stored.at,
      })
      .returning();
    await recordEvent(tx, principalActor(principal), {
      action: "data.import_validated",
      vendorId: principal.vendorId,
      at: stored.at,
      data: {
        importId: stored.id,
        source: stored.source,
        status: isValid ? "ready" : "failed",
        rows: Object.values(stored.report.tables).reduce((sum, table) => sum + table.rows, 0),
      },
    });
    return inserted as ImportRow;
  });
  return { row, isValid };
}

async function createTabularImport(deps: Deps, principal: Principal, input: ImportInput) {
  const at = deps.now();
  const id = newId("imp_", at);
  const draft = await draftOf(deps, principal, input);
  const { report } = await validateSnapshot(deps, principal, draft, at);
  const isCloud = (await instanceSetting(deps.db, "instance.profile")) === "cloud";
  const cap = isCloud ? await planQuotaOf(deps.db, principal.vendorId, "quotas.importRowsPerJob", at) : null;
  const rows = draft.snapshot.licenses.length + draft.snapshot.customers.length;
  if (cap !== null && rows > cap) {
    report.blockers.push({ code: "too_many_rows", rows: cap });
  }
  const mode = principal.mode as DataScope;
  const { row, isValid } = await storeImport(deps, principal, {
    id,
    source: input.source,
    scope: mode,
    report,
    mapping: { productId: draft.snapshot.targetProductId, mode },
    at,
  });
  if (!isValid) {
    throw importInvalid(id, report);
  }
  await saveSnapshot(deps, principal.vendorId, id, draft.snapshot);
  return importView(row);
}

async function draftOf(deps: Deps, principal: Principal, input: ImportInput): Promise<Draft> {
  const empty: Snapshot = {
    v: 1,
    source: input.source === "csv" ? "csv" : "keygen",
    targetProductId: null,
    products: [],
    features: [],
    plans: [],
    customers: [],
    licenses: [],
    warnings: {},
  };
  const fileIssue = (detail: string): Draft => ({ snapshot: empty, issues: [{ code: "file_invalid", detail }] });
  if (input.source === "csv") {
    if (!input.file || !input.productId) {
      return fileIssue("file_and_product_required");
    }
    const product = await ownedProduct(deps.db, principal, input.productId).catch(() => null);
    if (!product) {
      return fileIssue("unknown_product");
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(input.file);
    } catch {
      return fileIssue("not_utf8");
    }
    return parseCsv(text, { productId: product.id });
  }
  const ceiling = (await readSettings(deps.db, ["plans.maxActivationsCeiling"]))["plans.maxActivationsCeiling"];
  if (input.file) {
    const data = readKeygenFile(new TextDecoder().decode(input.file));
    return "code" in data ? { snapshot: empty, issues: [data] } : keygenDraft(data, { ceiling });
  }
  if (!input.keygenAccount || !input.keygenToken) {
    return fileIssue("file_or_credentials_required");
  }
  const url = input.keygenUrl ?? KEYGEN_DEFAULT_URL;
  if (!URL.canParse(url)) {
    return fileIssue("invalid_url");
  }
  const data = await fetchKeygen(deps, { url, account: input.keygenAccount, token: input.keygenToken });
  return "code" in data ? { snapshot: empty, issues: [data] } : keygenDraft(data, { ceiling });
}

async function assertRoomForImport(deps: Deps, principal: Principal) {
  const limits = await readSettings(deps.db, ["dataImports.uploadsPerHour", "dataImports.maxReadyPerVendor"]);
  await enforceRateLimit(
    deps.db,
    `dataImports:upload:${principal.vendorId}`,
    { max: limits["dataImports.uploadsPerHour"], seconds: UPLOAD_WINDOW_SECONDS },
    deps.now(),
  );
  const [ready] = await deps.db
    .select({ total: count() })
    .from(dataImports)
    .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.status, "ready")));
  const max = limits["dataImports.maxReadyPerVendor"];
  if ((ready?.total ?? 0) >= max) {
    throw new AppError(
      "imports_pending",
      defineMessage("this vendor has {max} imports waiting to be applied; apply or cancel one first"),
      { max },
      { max },
    );
  }
}

async function assertSourceAllowed(deps: Deps, principal: Principal, source: string) {
  if (source !== "marquekey") {
    await assertCapabilityEnabled(deps, "data.portability", principal.vendorId);
  }
}

export async function createImport(deps: Deps, principal: Principal, input: ImportInput) {
  await assertSourceAllowed(deps, principal, input.source);
  await assertRoomForImport(deps, principal);
  if (input.source !== "marquekey") {
    return createTabularImport(deps, principal, input);
  }
  if (!input.file) {
    throw new AppError("invalid_request", defineMessage("send the file to import"));
  }
  const key = keyOf(input);
  const at = deps.now();
  const id = newId("imp_", at);
  await (await dataFiles(deps)).putBytes(importKey(principal.vendorId, id), input.file);
  const analysis = await withOpenArchive(deps, { vendorId: principal.vendorId, importId: id, key }, (archive) =>
    analyze(deps, archive, { vendorId: principal.vendorId, scope: input.scope }),
  ).catch(async (error: unknown) => {
    await discardFile(deps, importKey(principal.vendorId, id));
    throw error;
  });
  const report =
    analysis instanceof ArchiveError
      ? { ...emptyReport(), blockers: [{ code: "unreadable" as const, detail: analysis.message }] }
      : analysis.report;
  const { row, isValid } = await storeImport(deps, principal, {
    id,
    source: "marquekey",
    scope: input.scope,
    report,
    mapping: analysis instanceof ArchiveError ? null : { stripeConnections: analysis.mapping },
    at,
  });
  if (!isValid) {
    await discardFile(deps, importKey(principal.vendorId, id));
    throw importInvalid(id, report);
  }
  return importView(row);
}

export async function listImports(deps: Deps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "imp_");
  const rows = await deps.db
    .select()
    .from(dataImports)
    .where(and(eq(dataImports.vendorId, principal.vendorId), afterPosition(window, IMPORTS_ORDER)))
    .orderBy(...orderOf(IMPORTS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), importView);
}

export async function getImport(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(dataImports)
    .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, id)));
  if (!row) {
    throw importNotFound();
  }
  return importView(row);
}

async function insertRows(tx: Tx, plan: ImportPlan, rows: readonly Row[]) {
  if (rows.length === 0) {
    return;
  }
  const columns = sql.join(
    plan.table.columns.map((column) => sql.identifier(column.name)),
    sql`, `,
  );
  const table = sql.identifier(plan.table.name);
  await tx.execute(
    sql`insert into ${table} (${columns}) select ${columns} from jsonb_populate_recordset(null::${table}, ${JSON.stringify(rows)}::jsonb)`,
  );
}

async function applyDeferred(tx: Tx, plan: ImportPlan, rows: readonly Row[], vendorId: string) {
  for (const row of rows) {
    const values = plan.deferredColumns.filter((column) => row[column] !== null && row[column] !== undefined);
    if (values.length === 0) {
      continue;
    }
    const set = sql.join(
      values.map((column) => sql`${sql.identifier(column)} = ${row[column]}`),
      sql`, `,
    );
    const where: SQL[] = plan.table.primaryKey.map((column) => sql`${sql.identifier(column)} = ${row[column]}`);
    await tx.execute(
      sql`update ${sql.identifier(plan.table.name)} set ${set} where vendor_id = ${vendorId} and ${sql.join(where, sql` and `)}`,
    );
  }
}

class MissingReference extends Error {
  readonly table: string;

  constructor(table: string) {
    super(`a row of ${table} references a record that is not in the file nor in this vendor`);
    this.table = table;
  }
}

async function writingTable<T>(table: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw isForeignKeyViolation(error) ? new MissingReference(table) : error;
  }
}

async function copyTables(
  tx: Tx,
  archive: OpenedArchive,
  analysis: Analysis,
  input: { vendorId: string; scope: DataScope },
) {
  let applied = 0;
  const deferred: { plan: ImportPlan; rows: Row[] }[] = [];
  const context: ImportContext = {
    vendorId: input.vendorId,
    scope: input.scope,
    mapping: analysis.mapping,
    srcUrl: analysis.srcUrl,
  };
  for (const plan of analysis.plans) {
    if (!Object.hasOwn(archive.manifest.tables, plan.table.name)) {
      continue;
    }
    const isSelfReferencing = plan.table.references.some((reference) => reference.table === plan.table.name);
    let batch: Row[] = [];
    const later: Row[] = [];
    for await (const line of archive.lines(plan.table.name)) {
      const row = prepareRow(plan, rowOf(line), context);
      if (row === null) {
        continue;
      }
      if (plan.deferredColumns.length > 0) {
        later.push({ ...row });
        for (const column of plan.deferredColumns) {
          row[column] = null;
        }
      }
      batch.push(row);
      applied += 1;
      if (!isSelfReferencing && batch.length >= INSERT_BATCH) {
        const full = batch;
        await writingTable(plan.table.name, () => insertRows(tx, plan, full));
        batch = [];
      }
    }
    const last = batch;
    await writingTable(plan.table.name, () => insertRows(tx, plan, last));
    if (later.length > 0) {
      deferred.push({ plan, rows: later });
    }
  }
  for (const { plan, rows } of deferred) {
    await writingTable(plan.table.name, () => applyDeferred(tx, plan, rows, input.vendorId));
  }
  await deriveImportedPalettes(tx, input.vendorId);
  return applied;
}

export async function applyImport(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { passphrase?: string | undefined; identity?: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  const [row] = await deps.db
    .select()
    .from(dataImports)
    .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, id)));
  if (!row) {
    throw importNotFound();
  }
  if (row.status !== "ready") {
    throw importInvalid(id, { ...emptyReport(), ...(row.report as Partial<ImportReport> | null) });
  }
  if (row.source !== "marquekey") {
    await assertSourceAllowed(deps, principal, row.source);
    return applyTabularImport(deps, principal, row);
  }
  const key = keyOf(input);
  const scope = { vendorId: principal.vendorId, scope: row.scope };
  const outcome = await withOpenArchive(deps, { vendorId: principal.vendorId, importId: id, key }, async (archive) => {
    const analysis = await analyze(deps, archive, scope);
    if (analysis.report.blockers.length > 0) {
      return { report: analysis.report, applied: null };
    }
    const at = deps.now();
    const applied = await deps.db
      .transaction(async (tx) => {
        await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, principal.vendorId)).for("update");
        await lockReadyImport(tx, principal.vendorId, id);
        if (await hasLiveLicenses(tx, principal.vendorId)) {
          throw importInvalid(id, { ...analysis.report, blockers: [{ code: "has_live_licenses" }] });
        }
        await lockGatedUnits(tx, principal.vendorId);
        const gated = await gateBlockers({ ...deps, db: tx }, principal.vendorId, analysis.report, analysis.units);
        if (gated.length > 0) {
          throw importInvalid(id, { ...analysis.report, blockers: gated });
        }
        const copied = await copyTables(tx, archive, analysis, scope);
        await assertImportWithinPlan(tx, principal.vendorId, at);
        const report = { ...analysis.report, appliedRows: copied };
        const [updated] = await tx
          .update(dataImports)
          .set({ status: "applied", report: report as unknown as Record<string, unknown> })
          .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, id)))
          .returning();
        await recordEvent(tx, principalActor(principal), {
          action: "data.import_applied",
          vendorId: principal.vendorId,
          at,
          data: { importId: id, source: row.source, rows: copied },
        });
        return updated as ImportRow;
      })
      .catch((error: unknown) => {
        if (error instanceof MissingReference) {
          throw importInvalid(id, {
            ...analysis.report,
            blockers: [{ code: "row_invalid", table: error.table, detail: "missing_reference" }],
          });
        }
        if (!isUniqueViolation(error)) {
          throw error;
        }
        throw new AppError("import_id_conflict", defineMessage("a record of the file already exists in this instance"));
      });
    return { report: analysis.report, applied };
  });
  if (outcome instanceof ArchiveError) {
    throw importInvalid(id, { ...emptyReport(), blockers: [{ code: "unreadable", detail: outcome.message }] });
  }
  if (outcome.applied === null) {
    throw importInvalid(id, outcome.report);
  }
  await discardFile(deps, importKey(principal.vendorId, id));
  return importView(outcome.applied);
}

export async function cancelImport(deps: Deps, principal: Principal, id: string) {
  const at = deps.now();
  const canceled = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(dataImports)
      .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, id)))
      .for("update");
    if (!row) {
      throw importNotFound();
    }
    if (row.status === "applied") {
      throw new AppError("invalid_transition", defineMessage("an applied import cannot be canceled"));
    }
    await tx.delete(dataImports).where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, id)));
    await recordEvent(tx, principalActor(principal), {
      action: "data.import_canceled",
      vendorId: principal.vendorId,
      at,
      data: { importId: id, source: row.source },
    });
    return row;
  });
  await dropSnapshot(deps, principal.vendorId, canceled.id);
}

export async function expireImports(deps: Deps) {
  const days = await instanceSetting(deps.db, "dataImports.retentionDays");
  const due = await deps.db
    .select({ id: dataImports.id, vendorId: dataImports.vendorId })
    .from(dataImports)
    .where(and(eq(dataImports.status, "ready"), lte(dataImports.createdAt, daysBefore(deps.now(), days))));
  for (const row of due) {
    const expired = await deps.db
      .update(dataImports)
      .set({ status: "expired" })
      .where(and(eq(dataImports.id, row.id), eq(dataImports.status, "ready")))
      .returning({ id: dataImports.id });
    if (expired.length > 0) {
      await dropSnapshot(deps, row.vendorId, row.id);
    }
  }
  return due.length;
}

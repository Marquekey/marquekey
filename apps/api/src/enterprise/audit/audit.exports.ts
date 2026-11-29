import { createHash } from "node:crypto";
import { auditChain, auditExportParts, auditExports } from "@marquekey/db/enterprise/audit";
import { events } from "@marquekey/db/events";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addHours } from "@marquekey/platform/time";
import { and, asc, eq, inArray, lte, notInArray, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { eventView } from "../../events/events.service.ts";
import { mayActInLive } from "../../infra/authz.ts";
import type { BaseDeps, Deps, Principal } from "../../infra/context.ts";
import { csvLine } from "../../infra/csv.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError, failureOf } from "../../infra/errors.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { vendorSetting } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { type SearchFilters, searchWhere, type Visibility } from "./audit.search.ts";

const READ_BATCH = 1_000;
const CSV_COLUMNS = [
  "id",
  "at",
  "mode",
  "productId",
  "actorType",
  "actorId",
  "action",
  "licenseId",
  "customerId",
  "resellerId",
  "requestId",
  "data",
] as const;
const ORDER = { sort: auditExports.createdAt, id: auditExports.id, direction: "desc" } as const;

type ExportRow = typeof auditExports.$inferSelect;
type EventRow = typeof events.$inferSelect;

export type AuditExportFormat = ExportRow["format"];

type StoredFilters = SearchFilters & { scopeMode: string } & Record<string, unknown>;

export function auditExportPartAad(row: { auditExportId: string; seq: number; isLast: boolean }) {
  return `audit_export_parts.bytes_enc:${row.auditExportId}:${row.seq}:${row.isLast ? "last" : "more"}`;
}

export function exportView(row: ExportRow) {
  return {
    id: row.id,
    format: row.format,
    status: row.status,
    filters: row.filters,
    sha256: row.fileSha256,
    expiresAt: row.expiresAt.toISOString(),
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function notFound() {
  return new AppError("not_found", defineMessage("this audit export does not exist, is not ready or has expired"));
}

export function assertVendorWide(principal: Principal) {
  if (principal.resellerId !== null || principal.productIds) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

export async function requestExport(
  deps: Deps,
  principal: Principal,
  input: { format: AuditExportFormat; filters: SearchFilters },
) {
  assertVendorWide(principal);
  searchWhere(principal, input.filters);
  if (!principal.apiKey) {
    await assertOwnerProof(deps, principal);
  }
  const at = deps.now();
  const ttl = await vendorSetting(deps.db, principal.vendorId, "audit.export.ttlHours");
  const id = newId("aex_", at);
  const filters: StoredFilters = { ...input.filters, scopeMode: principal.mode };
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(auditExports)
      .values({
        id,
        vendorId: principal.vendorId,
        filters,
        format: input.format,
        status: "pending",
        expiresAt: addHours(at, ttl),
        requestedBy: principal.apiKey?.id ?? principal.userId,
        createdAt: at,
      })
      .returning();
    if (!row) {
      throw new Error("the audit export was not stored");
    }
    await recordForPrincipal(tx, principal, {
      action: "audit.exported",
      vendorId: principal.vendorId,
      at,
      data: { exportId: id, format: input.format, filters: input.filters },
    });
    return exportView(row);
  });
}

export async function listExports(deps: Pick<BaseDeps, "db">, principal: Principal, request: PageRequest) {
  assertVendorWide(principal);
  const window = await pageWindow(deps.db, request, "aex_");
  const rows = await deps.db
    .select()
    .from(auditExports)
    .where(and(eq(auditExports.vendorId, principal.vendorId), afterPosition(window, ORDER)))
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), exportView);
}

function partStream(deps: Deps, row: ExportRow): ReadableStream<Uint8Array> {
  const open = deps.secrets.opener(deps.db, { vendorId: row.vendorId });
  const encoder = new TextEncoder();
  let seq = 0;
  let isDone = false;
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      if (isDone) {
        controller.close();
        return;
      }
      const [part] = await deps.db
        .select()
        .from(auditExportParts)
        .where(
          and(
            eq(auditExportParts.vendorId, row.vendorId),
            eq(auditExportParts.auditExportId, row.id),
            eq(auditExportParts.seq, seq),
          ),
        );
      if (!part) {
        throw new Error("a part of the audit export is missing");
      }
      const text = await open(part.bytesEnc, auditExportPartAad(part));
      seq += 1;
      isDone = part.isLast;
      controller.enqueue(encoder.encode(text));
    },
  });
}

export async function downloadExport(deps: Deps, principal: Principal, id: string) {
  assertVendorWide(principal);
  const [row] = await deps.db
    .select()
    .from(auditExports)
    .where(and(eq(auditExports.vendorId, principal.vendorId), eq(auditExports.id, id)));
  if (row?.status !== "ready" || row.expiresAt <= deps.now()) {
    throw notFound();
  }
  const scopeMode = (row.filters as Partial<StoredFilters>).scopeMode;
  if (scopeMode === "live" && !mayActInLive(principal)) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("this export has live data; use a credential with live access"),
      {},
      { mode: "live" },
    );
  }
  const [lastPart] = await deps.db
    .select({ seq: auditExportParts.seq })
    .from(auditExportParts)
    .where(
      and(
        eq(auditExportParts.vendorId, row.vendorId),
        eq(auditExportParts.auditExportId, row.id),
        eq(auditExportParts.isLast, true),
      ),
    );
  if (!lastPart) {
    throw notFound();
  }
  return {
    body: partStream(deps, row),
    sha256: row.fileSha256 ?? "",
    contentType: row.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
    fileName: `marquekey-audit-${row.id}.${row.format}`,
  };
}

function eventLine(format: AuditExportFormat, row: EventRow): string {
  const view = { ...eventView(row), resellerId: row.resellerId };
  return format === "csv" ? csvLine(CSV_COLUMNS.map((column) => view[column])) : JSON.stringify(view);
}

function chainLine(format: AuditExportFormat, row: typeof auditChain.$inferSelect): string {
  const data = { hash: row.hash, prevHash: row.prevHash, count: row.count };
  if (format === "csv") {
    return csvLine([`chain:${row.day}`, row.day, "", "", "system", "", "audit.chain", "", "", "", "", data]);
  }
  return JSON.stringify({ kind: "chain", day: row.day, ...data });
}

class TooLarge extends Error {}

class InvalidFilters extends Error {}

function filtersWhere(visibility: Visibility, filters: SearchFilters): SQL | undefined {
  try {
    return searchWhere(visibility, filters);
  } catch (error) {
    if (error instanceof AppError) {
      throw new InvalidFilters(error.message);
    }
    throw error;
  }
}

function partWriter(tx: Deps["db"], secrets: Deps["secrets"], row: ExportRow) {
  const hash = createHash("sha256");
  let seq = 0;
  return {
    write: async (lines: string[], isLast: boolean) => {
      const text = lines.map((line) => `${line}\n`).join("");
      hash.update(text, "utf8");
      const part = { vendorId: row.vendorId, auditExportId: row.id, seq, isLast };
      seq += 1;
      const bytesEnc = await secrets.seal(tx, { vendorId: row.vendorId }, text, auditExportPartAad(part));
      await tx.insert(auditExportParts).values({ ...part, bytesEnc });
    },
    digest: () => hash.digest("hex"),
  };
}

async function render(tx: Deps["db"], secrets: Deps["secrets"], row: ExportRow, maxEvents: number): Promise<string> {
  const { scopeMode, ...filters } = row.filters as unknown as StoredFilters;
  const visibility = {
    vendorId: row.vendorId,
    mode: scopeMode as Principal["mode"],
    resellerId: null,
    apiKey: null,
    productIds: null,
  };
  const where = filtersWhere(visibility, filters);
  const writer = partWriter(tx, secrets, row);
  let head: string[] = row.format === "csv" ? [csvLine(CSV_COLUMNS)] : [];
  let count = 0;
  let last: EventRow | null = null;
  for (;;) {
    const keyset: SQL | undefined = last
      ? sql`(${events.at}, ${events.id}) > (${last.at.toISOString()}::timestamptz, ${last.id})`
      : undefined;
    const rows: EventRow[] = await tx
      .select()
      .from(events)
      .where(and(where, keyset))
      .orderBy(asc(events.at), asc(events.id))
      .limit(READ_BATCH);
    count += rows.length;
    if (count > maxEvents) {
      throw new TooLarge();
    }
    if (rows.length > 0) {
      await writer.write([...head, ...rows.map((found) => eventLine(row.format, found))], false);
      head = [];
    }
    last = rows.at(-1) ?? last;
    if (rows.length < READ_BATCH) {
      break;
    }
  }
  const [fromDay, toDay] = [filters.from?.slice(0, 10), filters.to?.slice(0, 10)];
  const chain = await tx
    .select()
    .from(auditChain)
    .where(
      and(
        eq(auditChain.vendorId, row.vendorId),
        fromDay ? sql`${auditChain.day} >= ${fromDay}` : undefined,
        toDay ? sql`${auditChain.day} <= ${toDay}` : undefined,
      ),
    )
    .orderBy(asc(auditChain.day));
  await writer.write([...head, ...chain.map((link) => chainLine(row.format, link))], true);
  return writer.digest();
}

function isDeterministic(error: unknown): boolean {
  return error instanceof TooLarge || error instanceof InvalidFilters;
}

async function processExport(base: Deps, id: string, vendorId: string): Promise<"done" | "skipped"> {
  const deps = await withVendor(base, vendorId);
  if ((await capabilityStatus(deps, "audit.advanced", vendorId)) !== "enabled") {
    return "skipped";
  }
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(auditExports)
      .where(and(eq(auditExports.vendorId, vendorId), eq(auditExports.id, id), eq(auditExports.status, "pending")))
      .for("update", { skipLocked: true });
    if (!row) {
      return;
    }
    const maxEvents = await vendorSetting(tx, vendorId, "audit.export.maxEvents");
    const ttl = await vendorSetting(tx, vendorId, "audit.export.ttlHours");
    const at = deps.now();
    try {
      await tx.transaction(async (parts) => {
        const fileSha256 = await render(parts, deps.secrets, row, maxEvents);
        await parts
          .update(auditExports)
          .set({ status: "ready", fileSha256, expiresAt: addHours(at, ttl) })
          .where(and(eq(auditExports.vendorId, vendorId), eq(auditExports.id, id)));
      });
    } catch (error) {
      if (!isDeterministic(error)) {
        throw error;
      }
      await tx
        .update(auditExports)
        .set({ status: "failed" })
        .where(and(eq(auditExports.vendorId, vendorId), eq(auditExports.id, id)));
      deps.log("audit.export_failed", { exportId: id, vendorId, ...failureOf(error) });
    }
  });
  return "done";
}

async function expireExports(deps: Deps): Promise<number> {
  return deps.db.transaction(async (tx) => {
    const expired = await tx
      .update(auditExports)
      .set({ status: "expired" })
      .where(and(inArray(auditExports.status, ["ready", "pending"]), lte(auditExports.expiresAt, deps.now())))
      .returning({ id: auditExports.id });
    for (let index = 0; index < expired.length; index += READ_BATCH) {
      const ids = expired.slice(index, index + READ_BATCH).map((row) => row.id);
      await tx.delete(auditExportParts).where(inArray(auditExportParts.auditExportId, ids));
    }
    return expired.length;
  });
}

export async function runExports(deps: Deps): Promise<number> {
  await expireExports(deps);
  const skipped: string[] = [];
  let processed = 0;
  for (;;) {
    const [next] = await deps.db
      .select({ id: auditExports.id, vendorId: auditExports.vendorId })
      .from(auditExports)
      .where(
        and(eq(auditExports.status, "pending"), skipped.length > 0 ? notInArray(auditExports.id, skipped) : undefined),
      )
      .orderBy(asc(auditExports.createdAt), asc(auditExports.id))
      .limit(1);
    if (!next) {
      return processed;
    }
    try {
      if ((await processExport(deps, next.id, next.vendorId)) === "done") {
        processed += 1;
      } else {
        skipped.push(next.id);
      }
    } catch (error) {
      skipped.push(next.id);
      deps.log("audit.export_failed", { exportId: next.id, vendorId: next.vendorId, ...failureOf(error) });
    }
  }
}

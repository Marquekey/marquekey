import type { Db } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { productModes } from "@marquekey/db/products";
import { requestLogs } from "@marquekey/db/request-logs";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { RequestLogDetail, RequestLogSummary } from "@marquekey/platform/request-logs/request-logs.contract";
import type { Permission } from "@marquekey/platform/roles";
import { daysBefore } from "@marquekey/platform/time";
import { and, eq, gte, inArray, isNotNull, lt, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { AuthzMatrix } from "../infra/authz.registry.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { isTestMode, type RequestLogEntry, type RequestLogSink } from "../infra/request-logs.ts";
import { resellerVisible } from "../infra/scope.ts";
import { instanceSetting } from "../infra/settings.ts";
import { type ProductReach, productAccess } from "../permissions/permissions.service.ts";

const LOGS_ORDER: Keyset = { sort: requestLogs.at, id: requestLogs.id, direction: "desc" };
const READ_METHODS = ["GET", "HEAD", "OPTIONS"];

export function requestLogSink(db: Db): RequestLogSink {
  return async (entry) => {
    await storeRequestLog(db, entry);
  };
}

export async function storeRequestLog(db: Db, entry: RequestLogEntry): Promise<void> {
  const product = entry.productId
    ? sql<string | null>`(select ${productModes.productId} from ${productModes}
        where ${productModes.vendorId} = ${entry.vendorId} and ${productModes.productId} = ${entry.productId}
        and ${productModes.mode} = ${entry.mode})`
    : null;
  const reseller =
    entry.licenseId === null
      ? entry.resellerId
      : sql<string | null>`(select ${licenses.resellerId} from ${licenses}
          where ${licenses.vendorId} = ${entry.vendorId} and ${licenses.id} = ${entry.licenseId})`;
  await db.insert(requestLogs).values({
    id: newId("rql_", entry.at),
    vendorId: entry.vendorId,
    resellerId: reseller,
    licenseId: entry.licenseId,
    productId: product,
    mode: entry.mode,
    at: entry.at,
    method: entry.method,
    route: entry.route,
    path: entry.path,
    status: entry.status,
    code: entry.code,
    operationId: entry.operationId,
    durationMs: entry.durationMs,
    credentialKind: entry.credentialKind,
    credentialId: entry.credentialId,
    instanceJkt: entry.instanceJkt,
    requestId: entry.requestId,
    requestHeaders: entry.headers,
    requestBodyRedacted: entry.requestBody,
    responseBodyRedacted: entry.responseBody,
  });
}

export interface RequestLogFilters {
  status?: number | undefined;
  statusClass?: "2xx" | "3xx" | "4xx" | "5xx" | undefined;
  route?: string | undefined;
  credentialKind?: RequestLogEntry["credentialKind"] | undefined;
  credentialId?: string | undefined;
  licenseId?: string | undefined;
  instanceJkt?: string | undefined;
  requestId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
}

type RequestLogRow = typeof requestLogs.$inferSelect;

function summaryOf(row: RequestLogRow): RequestLogSummary {
  return {
    id: row.id,
    at: row.at.toISOString(),
    method: row.method,
    route: row.route,
    path: row.path,
    status: row.status,
    code: row.code,
    durationMs: row.durationMs,
    credentialKind: row.credentialKind,
    credentialId: row.credentialId,
    instanceJkt: row.instanceJkt,
    productId: row.productId,
    requestId: row.requestId,
  };
}

function detailOf(row: RequestLogRow): RequestLogDetail {
  return {
    ...summaryOf(row),
    requestHeaders: row.requestHeaders,
    requestBody: row.requestBodyRedacted ?? null,
    responseBody: row.responseBodyRedacted ?? null,
  };
}

function assertTestMode(principal: Principal) {
  if (!isTestMode(principal.mode)) {
    throw new AppError("test_mode_only", defineMessage("request logs exist only in test mode"));
  }
}

interface ReachableOperations {
  operations: string[];
  reach: ProductReach;
}

function reachKey(reach: ProductReach): string {
  if (reach === null) {
    return "all";
  }
  const [kind, ids] = "only" in reach ? ["only", reach.only] : ["except", reach.except];
  return `${kind}:${[...ids].sort().join(",")}`;
}

function operationsAllowed(
  authz: AuthzMatrix,
  principal: Principal,
  fallback: "read" | "write",
): ReachableOperations[] {
  const groups = new Map<string, ReachableOperations>();
  for (const [operationId, row] of Object.entries(authz)) {
    if (row.permission === undefined) {
      continue;
    }
    const access = row.access ?? fallback;
    const mode = access === "write" && row.writes !== "mode" ? "live" : principal.mode;
    const allowed = productAccess(principal, row.permission as Permission, access, mode);
    if (!allowed.allowed) {
      continue;
    }
    const key = reachKey(allowed.reach);
    const group = groups.get(key) ?? { operations: [], reach: allowed.reach };
    group.operations.push(operationId);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function productReachOf(reach: ProductReach): SQL | undefined {
  if (reach === null) {
    return undefined;
  }
  if ("only" in reach) {
    return inArray(requestLogs.productId, [...reach.only]);
  }
  return reach.except.size === 0
    ? undefined
    : and(isNotNull(requestLogs.productId), notInArray(requestLogs.productId, [...reach.except]));
}

function operationsVisible(authz: AuthzMatrix, principal: Principal, fallback: "read" | "write"): SQL[] {
  const methods =
    fallback === "read" ? inArray(requestLogs.method, READ_METHODS) : notInArray(requestLogs.method, READ_METHODS);
  return operationsAllowed(authz, principal, fallback).flatMap(({ operations, reach }) => {
    const condition = and(inArray(requestLogs.operationId, operations), methods, productReachOf(reach));
    return condition === undefined ? [] : [condition];
  });
}

function instanceRowsVisible(authz: AuthzMatrix, principal: Principal): SQL[] {
  const row = authz["licenses.list"];
  if (row?.permission === undefined) {
    return [];
  }
  const allowed = productAccess(principal, row.permission as Permission, row.access ?? "read", principal.mode);
  if (!allowed.allowed) {
    return [];
  }
  const condition = and(eq(requestLogs.credentialKind, "instance"), productReachOf(allowed.reach));
  return condition === undefined ? [] : [condition];
}

function visibleTo(authz: AuthzMatrix, principal: Principal): SQL | undefined {
  const own = principal.apiKey?.id ?? principal.session?.id;
  return and(
    resellerVisible(requestLogs.resellerId, principal),
    or(
      own === undefined ? undefined : eq(requestLogs.credentialId, own),
      ...operationsVisible(authz, principal, "read"),
      ...operationsVisible(authz, principal, "write"),
      ...instanceRowsVisible(authz, principal),
    ) ?? sql`false`,
  );
}

function licenseMatches(licenseId: string): SQL {
  const segment = `/licenses/${licenseId}`;
  return or(
    eq(requestLogs.licenseId, licenseId),
    eq(sql`right(${requestLogs.path}, ${segment.length})`, segment),
    sql`strpos(${requestLogs.path}, ${`${segment}/`}) > 0`,
  ) as SQL;
}

export async function listRequestLogs(
  deps: BaseDeps,
  principal: Principal,
  authz: AuthzMatrix,
  request: PageRequest,
  filters: RequestLogFilters,
) {
  assertTestMode(principal);
  const window = await pageWindow(deps.db, request, "rql_");
  const statusFloor = filters.statusClass ? Number(filters.statusClass[0]) * 100 : undefined;
  const rows = await deps.db
    .select()
    .from(requestLogs)
    .where(
      and(
        eq(requestLogs.vendorId, principal.vendorId),
        eq(requestLogs.mode, principal.mode),
        visibleTo(authz, principal),
        filters.status === undefined ? undefined : eq(requestLogs.status, filters.status),
        statusFloor === undefined
          ? undefined
          : and(gte(requestLogs.status, statusFloor), lt(requestLogs.status, statusFloor + 100)),
        filters.route === undefined ? undefined : eq(requestLogs.route, filters.route),
        filters.credentialKind === undefined ? undefined : eq(requestLogs.credentialKind, filters.credentialKind),
        filters.credentialId === undefined ? undefined : eq(requestLogs.credentialId, filters.credentialId),
        filters.licenseId === undefined ? undefined : licenseMatches(filters.licenseId),
        filters.instanceJkt === undefined ? undefined : eq(requestLogs.instanceJkt, filters.instanceJkt),
        filters.requestId === undefined ? undefined : eq(requestLogs.requestId, filters.requestId),
        filters.from === undefined ? undefined : gte(requestLogs.at, filters.from),
        filters.to === undefined ? undefined : lt(requestLogs.at, filters.to),
        afterPosition(window, LOGS_ORDER),
      ),
    )
    .orderBy(...orderOf(LOGS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.at, id: row.id }),
    (row) => summaryOf(row),
  );
}

export async function getRequestLog(
  deps: BaseDeps,
  principal: Principal,
  authz: AuthzMatrix,
  id: string,
): Promise<RequestLogDetail> {
  assertTestMode(principal);
  const [row] = await deps.db
    .select()
    .from(requestLogs)
    .where(
      and(
        eq(requestLogs.id, id),
        eq(requestLogs.vendorId, principal.vendorId),
        eq(requestLogs.mode, principal.mode),
        visibleTo(authz, principal),
      ),
    )
    .limit(1);
  if (!row) {
    throw new AppError("not_found", defineMessage("request log not found"));
  }
  return detailOf(row);
}

export async function requestLogsRetention(deps: BaseDeps, principal: Principal) {
  assertTestMode(principal);
  return { retentionDays: await instanceSetting(deps.db, "requestLogs.retentionDays") };
}

export async function maintainRequestLogs(deps: Pick<BaseDeps, "db" | "now">) {
  const [retentionDays, aheadDays] = await Promise.all([
    instanceSetting(deps.db, "requestLogs.retentionDays"),
    instanceSetting(deps.db, "requestLogs.partitionsAheadDays"),
  ]);
  const now = deps.now();
  await deps.db.execute(
    sql`select ensure_day_partitions('request_logs', ${aheadDays}, ${now.toISOString()}::timestamptz)`,
  );
  const result = await deps.db.execute<{ dropped: number }>(
    sql`select drop_day_partitions_before('request_logs', ${daysBefore(now, retentionDays).toISOString()}::timestamptz) as dropped`,
  );
  return Number(result[0]?.dropped ?? 0);
}

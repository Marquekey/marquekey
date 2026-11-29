import type { Mode } from "@marquekey/contracts/primitives";
import { idempotencyKeys } from "@marquekey/db/idempotency";
import { defineMessage } from "@marquekey/i18n";
import { secondsBefore } from "@marquekey/platform/time";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { inBatches } from "./batches.ts";
import type { AppEnv, Deps, Principal, Tx } from "./context.ts";
import { sha256HexOfParts } from "./encoding.ts";
import { AppError } from "./errors.ts";
import { canonicalJson } from "./json.ts";
import { instanceSetting, readSettings } from "./settings.ts";

export const IDEMPOTENCY_HEADER = "idempotency-key";
export const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export const REPLAYED_HEADER = "idempotent-replayed";

const KEY = new RegExp(`^[\\x21-\\x7e]{1,${IDEMPOTENCY_KEY_MAX_LENGTH}}$`);

const CONFLICT = defineMessage("this Idempotency-Key was already used with another request");
const INVALID_KEY = defineMessage("Idempotency-Key: use 1 to 255 visible ASCII characters");
const MISSING_KEY = defineMessage("this operation requires an Idempotency-Key header");

interface Claim {
  vendorId: string;
  mode: Mode;
  credential: string;
  key: string;
  requestHash: string;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

function canonicalBody(bytes: Uint8Array): string | Uint8Array {
  try {
    return canonicalJson(JSON.parse(STRICT_UTF8.decode(bytes)));
  } catch {
    return bytes;
  }
}

export function credentialOf(principal: Principal): string {
  return principal.apiKey ? `api_key:${principal.apiKey.id}` : `user:${principal.userId}`;
}

export function idempotencyAad(claim: { vendorId: string; mode: string; credential: string; key: string }): string {
  return `idempotency_keys:${claim.vendorId}:${claim.mode}:${claim.credential}:${claim.key}`;
}

function rowOf(claim: Claim) {
  return and(
    eq(idempotencyKeys.vendorId, claim.vendorId),
    eq(idempotencyKeys.mode, claim.mode),
    eq(idempotencyKeys.credential, claim.credential),
    eq(idempotencyKeys.key, claim.key),
  );
}

class RollBack extends Error {}

async function claimIn(tx: Tx, deps: Deps, claim: Claim, at: Date): Promise<Response | null> {
  const ttlSeconds = await instanceSetting(tx, "idempotency.ttlSeconds");
  await tx
    .delete(idempotencyKeys)
    .where(and(rowOf(claim), lt(idempotencyKeys.createdAt, secondsBefore(at, ttlSeconds))));
  const inserted = await tx
    .insert(idempotencyKeys)
    .values({ ...claim, createdAt: at })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (inserted.length > 0) {
    return null;
  }
  const [stored] = await tx.select().from(idempotencyKeys).where(rowOf(claim));
  if (!stored || stored.requestHash !== claim.requestHash || stored.response === null || stored.statusCode === null) {
    throw new AppError("idempotency_conflict", CONFLICT);
  }
  const text = await deps.secrets.open(tx, { vendorId: claim.vendorId }, stored.response, idempotencyAad(claim));
  return new Response(text, {
    status: stored.statusCode,
    headers: { "content-type": "application/json", [REPLAYED_HEADER]: "true" },
  });
}

async function storeResponse(tx: Tx, deps: Deps, claim: Claim, response: Response) {
  const sealed = await deps.secrets.seal(
    tx,
    { vendorId: claim.vendorId },
    await response.clone().text(),
    idempotencyAad(claim),
  );
  await tx.update(idempotencyKeys).set({ response: sealed, statusCode: response.status }).where(rowOf(claim));
}

async function claimFor(c: Context<AppEnv>, principal: Principal, key: string): Promise<Claim> {
  const url = new URL(c.req.url);
  const body = new Uint8Array(await c.req.arrayBuffer());
  return {
    vendorId: principal.vendorId,
    mode: principal.mode,
    credential: credentialOf(principal),
    key,
    requestHash: sha256HexOfParts([`${c.req.method} ${url.pathname}${url.search}\n`, canonicalBody(body)]),
  };
}

export const requireIdempotencyKey: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header(IDEMPOTENCY_HEADER) === undefined) {
    throw new AppError("invalid_request", MISSING_KEY);
  }
  await next();
};

export const idempotency: MiddlewareHandler<AppEnv> = async (c, next) => {
  const key = c.req.header(IDEMPOTENCY_HEADER);
  const principal = c.var.principal;
  if (key === undefined || !principal) {
    await next();
    return;
  }
  if (!KEY.test(key)) {
    throw new AppError("invalid_request", INVALID_KEY);
  }
  const deps = c.var.deps;
  const claim = await claimFor(c, principal, key);
  try {
    const replay = await deps.db.transaction(async (tx) => {
      const stored = await claimIn(tx, deps, claim, deps.now());
      if (stored) {
        return stored;
      }
      c.set("rollbackDeps", deps);
      c.set("deps", { ...deps, db: tx });
      await next();
      if (c.res.status < 200 || c.res.status >= 300) {
        throw new RollBack();
      }
      await storeResponse(tx, deps, claim, c.res);
      return null;
    });
    if (replay) {
      return replay;
    }
  } catch (error) {
    if (!(error instanceof RollBack)) {
      throw error;
    }
  } finally {
    c.set("deps", deps);
  }
};

export async function purgeIdempotencyKeys(deps: Pick<Deps, "db" | "now">): Promise<number> {
  const settings = await readSettings(deps.db, ["idempotency.ttlSeconds", "idempotency.purgeBatchSize"]);
  const batch = settings["idempotency.purgeBatchSize"];
  const expired = lt(idempotencyKeys.createdAt, secondsBefore(deps.now(), settings["idempotency.ttlSeconds"]));
  return inBatches(batch, async () => {
    const [row] = await deps.db.execute<{ removed: number }>(
      sql`with removed as (
        delete from ${idempotencyKeys} where ctid = any(array(select ctid from ${idempotencyKeys} where ${expired} limit ${batch}))
        returning 1
      ) select count(*)::int as removed from removed`,
    );
    return row?.removed ?? 0;
  });
}

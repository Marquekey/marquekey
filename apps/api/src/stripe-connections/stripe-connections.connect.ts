import { createHmac, randomBytes } from "node:crypto";
import { type LiveOrTest, modeSchema } from "@marquekey/contracts/primitives";
import { stripeConnections } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { z } from "zod";
import { principalActor } from "../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { b64urlDecode, b64urlEncode, timingSafeEqual } from "../infra/encoding.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { STRIPE_API_VERSION, StripeApiError } from "../infra/stripe.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import {
  accountInUse,
  assertAccountFree,
  assignWhenFirst,
  type ConnectionRow,
  type ConnectionScope,
  connectPlatformName,
  connectPlatformOf,
  discardEndpoint,
  findConnection,
  isLiveMode,
  prepareStripeSide,
  publicUrlOf,
  reconnectRow,
  reconnectWithKey,
  recordConnected,
  STRIPE_CONNECT_WEBHOOK_EVENTS,
  stripeFailure,
} from "./stripe-connections.service.ts";

const AUTHORIZE_URL = "https://connect.stripe.com/oauth/authorize";
const STATE_LABEL = "marquekey:stripe-connect-state:";
const DASHBOARD_PATH = "/dashboard/sales/stripe";

const ConnectState = z.object({
  vendorId: z.string(),
  userId: z.string(),
  mode: modeSchema,
  connectionId: z.string().nullable(),
  expiresAt: z.number().int(),
  nonce: z.string(),
});

type ConnectStateValue = z.infer<typeof ConnectState>;

function stateSignature(deps: Pick<Deps, "config">, payload: string): string {
  return createHmac("sha256", deps.config.MARQUEKEY_SESSION_SECRET).update(`${STATE_LABEL}${payload}`).digest("hex");
}

function signState(deps: Pick<Deps, "config">, state: ConnectStateValue): string {
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify(state)));
  return `${payload}.${stateSignature(deps, payload)}`;
}

function readState(deps: Pick<Deps, "config" | "now">, value: string | undefined): ConnectStateValue | null {
  const [payload = "", signature = "", ...rest] = (value ?? "").split(".");
  if (rest.length > 0 || !timingSafeEqual(signature, stateSignature(deps, payload))) {
    return null;
  }
  try {
    const parsed = ConnectState.safeParse(JSON.parse(new TextDecoder().decode(b64urlDecode(payload))));
    return parsed.success && parsed.data.expiresAt * 1000 > deps.now().getTime() ? parsed.data : null;
  } catch {
    return null;
  }
}

function connectUnavailable() {
  return new AppError("stripe_connect_unavailable", defineMessage("the Connect platform of this mode is not set up"));
}

async function authorizeUrl(deps: Deps, principal: Principal, connectionId: string | null) {
  const platform = await connectPlatformOf(deps, deps.db, principal.mode);
  if (!platform) {
    throw connectUnavailable();
  }
  const minutes = await instanceSetting(deps.db, "stripe.connectStateTtlMinutes");
  const state = signState(deps, {
    vendorId: principal.vendorId,
    userId: principal.userId,
    mode: principal.mode,
    connectionId,
    expiresAt: Math.floor(deps.now().getTime() / 1000) + minutes * 60,
    nonce: randomBytes(16).toString("hex"),
  });
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", platform.clientId);
  url.searchParams.set("scope", "read_write");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", publicUrlOf(deps, "/v1/stripe/connect/callback"));
  return url.toString();
}

export async function startConnect(deps: Deps, principal: Principal) {
  return { url: await authorizeUrl(deps, principal, null) };
}

function oauthFailed() {
  return new AppError("stripe_oauth_failed", defineMessage("the Stripe authorization is not valid or expired"));
}

async function exchange(deps: Deps, state: ConnectStateValue, code: string) {
  const platform = await connectPlatformOf(deps, deps.db, state.mode);
  if (!platform) {
    throw connectUnavailable();
  }
  const grant = await deps.stripe.exchangeOAuthCode(platform.secretKey, code).catch((error: unknown) => {
    throw error instanceof StripeApiError && error.status === 400 ? oauthFailed() : stripeFailure(error);
  });
  if (grant.livemode !== isLiveMode(state.mode)) {
    throw new AppError("mode_mismatch", defineMessage("the Stripe account was authorized in the other mode"));
  }
  return { grant, client: deps.stripe.client({ secretKey: platform.secretKey, account: grant.accountId }) };
}

async function createConnectConnection(
  deps: Deps,
  principal: Principal,
  scope: ConnectionScope,
  accountId: string,
  client: ReturnType<Deps["stripe"]["client"]>,
) {
  const now = deps.now();
  const id = newId("stc_", now);
  const side = await prepareStripeSide(deps, client, { id, kind: "connect" });
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const [row] = await tx
        .insert(stripeConnections)
        .values({
          id,
          vendorId: scope.vendorId,
          mode: scope.mode,
          resellerId: scope.resellerId,
          kind: "connect",
          accountId,
          billingPortalConfigurationId: side.billingPortalConfigurationId,
          livemode: isLiveMode(scope.mode),
          status: "active",
          connectedAt: now,
        })
        .returning();
      const created = row as ConnectionRow;
      const productIds = await assignWhenFirst(tx, created);
      await recordConnected(tx, principalActor(principal), created, now, { productIds, reconnected: false });
      return created;
    });
  } catch (error) {
    throw isUniqueViolation(error) ? accountInUse() : error;
  }
}

async function finishConnect(deps: Deps, principal: Principal, state: ConnectStateValue, code: string) {
  const scope: ConnectionScope = { vendorId: state.vendorId, mode: state.mode, resellerId: null };
  const existing = state.connectionId ? await findConnection(deps.db, scope, state.connectionId) : null;
  const { grant, client } = await exchange(deps, state, code);
  if (existing) {
    return reconnectRow(deps, principalActor(principal), scope, existing, {
      accountId: grant.accountId,
      secretKey: null,
      client,
    });
  }
  await assertAccountFree(deps.db, scope, grant.accountId);
  return createConnectConnection(deps, principal, scope, grant.accountId, client);
}

export interface CallbackQuery {
  code?: string | undefined;
  state?: string | undefined;
  error?: string | undefined;
}

export async function completeConnect(deps: Deps, principal: Principal, query: CallbackQuery): Promise<string> {
  const back = (params: Record<string, string>) =>
    `${publicUrlOf(deps, DASHBOARD_PATH)}?${new URLSearchParams(params).toString()}`;
  const state = readState(deps, query.state);
  const isOwnState = state?.vendorId === principal.vendorId && state.userId === principal.userId;
  if (!state || !isOwnState || query.error || !query.code) {
    return back({ error: query.error === "access_denied" ? "access_denied" : "stripe_oauth_failed" });
  }
  try {
    const row = await finishConnect(deps, principal, state, query.code);
    return back({ connected: row.id, mode: state.mode });
  } catch (error) {
    if (error instanceof AppError) {
      return back({ error: error.code, mode: state.mode });
    }
    throw error;
  }
}

const PlatformInput = z.strictObject({
  clientId: z.string().regex(/^ca_[A-Za-z0-9]{8,255}$/),
  secretKey: z.string().regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,255}$/),
});

export async function setConnectPlatform(deps: Deps, mode: LiveOrTest, text: string) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const input = PlatformInput.safeParse(json);
  if (!input.success) {
    throw new AppError(
      "invalid_request",
      defineMessage('send {"clientId": "ca_...", "secretKey": "sk_{mode}_..."} on the standard input'),
      { mode },
    );
  }
  if (input.data.secretKey.includes("_live_") !== isLiveMode(mode)) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("secretKey: the key is not of {mode} mode"),
      { mode },
      { setting: "secretKey" },
    );
  }
  const client = deps.stripe.client({ secretKey: input.data.secretKey });
  await client.retrieveAccount().catch((error: unknown) => {
    throw stripeFailure(error);
  });
  const previous = await connectPlatformOf(deps, deps.db, mode);
  const endpoint = await client
    .createWebhookEndpoint(
      {
        url: publicUrlOf(deps, `/v1/stripe/connect-webhook/${mode}`),
        enabled_events: STRIPE_CONNECT_WEBHOOK_EVENTS,
        api_version: STRIPE_API_VERSION,
        connect: true,
      },
      `connect-platform:${mode}:${randomBytes(8).toString("hex")}`,
    )
    .catch((error: unknown) => {
      throw stripeFailure(error);
    });
  const value = {
    clientId: input.data.clientId,
    secretKey: input.data.secretKey,
    webhookEndpointId: endpoint.id,
    webhookSecret: endpoint.secret,
  };
  await deps.db.transaction((tx: Tx) =>
    writeInstanceSecret(tx, deps, connectPlatformName(mode), JSON.stringify(value), deps.now()),
  );
  if (previous) {
    await discardEndpoint(deps, deps.stripe.client({ secretKey: previous.secretKey }), previous.webhookEndpointId);
  }
  return { webhookEndpointId: endpoint.id };
}

export async function reconnectConnection(deps: Deps, principal: Principal, id: string, secretKey: string | undefined) {
  const row = await findConnection(deps.db, principal, id);
  if (row.kind === "api_key") {
    return { ...(await reconnectWithKey(deps, principal, row, secretKey ?? null)), authorizeUrl: null };
  }
  if (secretKey !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("secretKey: this connection uses Stripe Connect; reconnect it by authorizing again"),
      {},
      { setting: "secretKey" },
    );
  }
  return { connection: null, authorizeUrl: await authorizeUrl(deps, principal, row.id), warnings: [] };
}

import type { OpenAPIHono } from "@hono/zod-openapi";
import { type CredentialKind, type LiveOrTest, type Mode, modeSchema } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import type { resellers } from "@marquekey/db/resellers";
import type { AuthMethod, SessionKind } from "@marquekey/db/sessions";
import type { Locale } from "@marquekey/i18n";
import type { AccessLevel, Role } from "@marquekey/platform/roles";
import type { Context } from "hono";
import type { AuthRuntime } from "./auth.ts";
import type { AuthzMatrix } from "./authz.registry.ts";
import type { Config } from "./config.ts";
import type { SecretBox } from "./crypto.ts";
import type { DatabaseDumper } from "./database-dump.ts";
import type { DnsNetwork } from "./dns.ts";
import type { Log } from "./logger.ts";
import type { MailTransport } from "./mail-transport.ts";
import type { OutboundHttp } from "./outbound-http.ts";
import type { ProviderGateway } from "./providers.ts";
import type { RequestLogSink } from "./request-logs.ts";
import type { StripeGateway } from "./stripe.ts";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface Session {
  id: string;
  kind: SessionKind;
  userId: string;
  vendorId: string | null;
  modeMax: LiveOrTest | null;
  authMethod: AuthMethod;
  authenticatedAt: Date;
  reauthenticatedAt: Date | null;
  reauthMethod: AuthMethod | null;
  ssoConnectionId: string | null;
  idpMfa: boolean;
  secondFactorAt: Date | null;
  lastActiveAt: Date;
  user: {
    id: string;
    email: string;
    name: string;
    locale: string | null;
    isInstanceOperator: boolean;
    twoFactorEnabled: boolean;
    hasPasskey: boolean;
  };
}

export interface ApiKeyGrant {
  id: string;
  scopes: ReadonlySet<string>;
  productIds: readonly string[] | null;
}

export interface Principal {
  vendorId: string;
  mode: Mode;
  resellerId: string | null;
  credentialKind: CredentialKind;
  userId: string;
  role: Role | null;
  breakGlass: { id: string; level: "read" | "admin" } | null;
  apiKey: ApiKeyGrant | null;
  session: Session | null;
  productIds: readonly string[] | null;
  archivedProductIds?: readonly string[];
  grants: ProductGrants | null;
}

export interface ProductGrants {
  user: ReadonlyMap<string, GrantLevels>;
  key: ReadonlyMap<string, GrantLevels> | null;
}

export type GrantLevels = Readonly<Record<string, AccessLevel>>;

export type Actor =
  | { type: "user"; id: string }
  | { type: "api_key"; id: string }
  | { type: "instance"; id: string }
  | { type: "store_customer"; id: string }
  | { type: "system" };

export interface InstanceCaller {
  vendorId: string;
  productId: string;
  mode: Mode;
  instanceJkt: string;
  activationId: string | null;
  licenseId: string;
}

export interface ScimPrincipal {
  id: string;
  vendorId: string;
  ssoConnectionId: string;
}

export interface SignedInstance extends InstanceCaller {
  activationId: string;
  licenseId: string;
  epoch: number;
  signedAt: Date;
  fingerprint: string;
}

export function actorOf(principal: Principal): Actor {
  return principal.apiKey ? { type: "api_key", id: principal.apiKey.id } : { type: "user", id: principal.userId };
}

export interface TenantScope {
  vendorId: string;
  productId: string;
  mode: Mode;
}

export function scopeOf(row: { vendorId: string; productId: string; mode: string }): TenantScope {
  return { vendorId: row.vendorId, productId: row.productId, mode: modeSchema.parse(row.mode) };
}

export type RowLock = "none" | "share" | "update";

export interface BaseDeps {
  db: Db | Tx;
  config: Config;
  now: () => Date;
  log: Log;
  rowLevelSecurity?: boolean;
}

export type Listen = (channel: string, onNotify: (payload: string | null) => void) => Promise<() => Promise<void>>;

export interface Deps extends BaseDeps {
  secrets: SecretBox;
  listen: Listen;
  auth: AuthRuntime;
  dns: DnsNetwork;
  randomBytes: (size: number) => Buffer;
  socketIp?: (c: Context) => string | undefined;
  requestLog: RequestLogSink;
  outbound: OutboundHttp;
  stripe: StripeGateway;
  providers: ProviderGateway;
  mail: MailTransport;
  backups: BackupRuntime;
  updates: UpdateRuntime;
  exports: ExportRuntime;
  artifacts: ArtifactsRuntime;
  marquekeyPublicKeys?: readonly string[];
  owner?: Db;
}

export interface ExportRuntime {
  directory: string;
}

export interface ArtifactsRuntime {
  directory: string;
}

export interface BackupRuntime {
  directory: string;
  dumper: DatabaseDumper;
}

export interface ReleaseTrust {
  trustedRoot: unknown;
  ctlogThreshold: number;
}

export interface ReleaseOrigin {
  updatesUrl: string | null;
  repository: string | null;
}

export interface UpdateRuntime {
  directory: string;
  trust: ReleaseTrust;
  origin: ReleaseOrigin;
}

export interface SimulatorBinding {
  simulatorRun?: string;
}

export interface AppEnv {
  Bindings: SimulatorBinding;
  Variables: {
    deps: Deps;
    rollbackDeps?: Deps;
    clientIp: string;
    locale: Locale;
    principal: Principal;
    instance: InstanceCaller;
    signedInstance: SignedInstance;
    scimToken: ScimPrincipal;
    exchangeReseller: typeof resellers.$inferSelect;
    session: Session;
    operationId: string;
    requestId: string;
    secretFields: ReadonlySet<string>;
    authz: AuthzMatrix;
  };
}

export type App = OpenAPIHono<AppEnv>;

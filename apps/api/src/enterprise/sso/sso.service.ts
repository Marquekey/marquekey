import { isDeepStrictEqual } from "node:util";
import { authPolicies } from "@marquekey/db/auth-policies";
import { domains } from "@marquekey/db/domains";
import { ssoAuthRequests, ssoConnectionDomains, ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { rateLimitAddress } from "../../infra/client-ip.ts";
import { type Actor, actorOf, type BaseDeps, type Deps, type Principal, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { PLAIN_DETAIL } from "../../infra/i18n.ts";
import type { AccessSession } from "../../infra/identity.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { enforceRateLimit, perMinute } from "../../infra/rate-limit.ts";
import type { LicenseDeps } from "../../license/license.service.ts";
import { assertOwnerProof, revokeConnectionSessions } from "../../sessions/sessions.service.ts";
import {
  checkIssuerRules,
  discoverOidc,
  forgetJwksCache,
  OIDC_IDENTITY_FIELDS,
  type OidcConfig,
  OidcConfigSchema,
  OidcSettingsSchema,
  oidcRedirectUri,
} from "./sso.oidc.ts";
import {
  describeCertificate,
  fetchIdpMetadata,
  normalizeCertificate,
  parseIdpMetadata,
  SAML_IDENTITY_FIELDS,
  type SamlConfig,
  SamlConfigSchema,
  samlAcsUrl,
  samlMetadataUrl,
  samlServiceProviderMetadata,
} from "./sso.saml.ts";

const CONNECTIONS_ORDER: Keyset = { sort: ssoConnections.createdAt, id: ssoConnections.id, direction: "asc" };

type ConnectionRow = typeof ssoConnections.$inferSelect;

export interface ConnectionInput {
  protocol: "oidc" | "saml";
  name?: string | undefined;
  allowMissingEmailVerified?: boolean | undefined;
  jitProvisioning?: boolean | undefined;
  domainIds?: string[] | undefined;
  issuer?: string | undefined;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  scopes?: string[] | undefined;
  emailClaim?: string | undefined;
  nameClaim?: string | undefined;
  tenantRestriction?: { hd?: string | undefined } | null | undefined;
  mfaAcrValues?: string[] | undefined;
  idpMetadataXml?: string | undefined;
  idpMetadataUrl?: string | undefined;
  idpEntityId?: string | undefined;
  idpSsoUrl?: string | undefined;
  idpCertificates?: string[] | undefined;
  nameIdFormat?: SamlConfig["nameIdFormat"] | undefined;
  emailAttribute?: string | undefined;
  nameAttribute?: string | undefined;
  requireMfaContext?: string[] | undefined;
}

const DEFAULT_SETTINGS = {
  scopes: ["openid", "email", "profile"],
  emailClaim: "email",
  nameClaim: "name",
  tenantRestriction: null,
  allowMissingEmailVerified: false,
  mfaAcrValues: [],
};

const ClaimsSchema = z.record(z.string(), z.unknown());

const CONNECTION_NOT_FOUND = defineMessage("SSO connection not found");

export function ssoSecretAad(row: Pick<ConnectionRow, "vendorId" | "id">): string {
  return `sso_connections:${row.vendorId}:${row.id}`;
}

export function parseConnection(row: ConnectionRow) {
  if (row.protocol === "saml") {
    return { ...row, protocol: "saml" as const, config: SamlConfigSchema.parse(row.config) };
  }
  return { ...row, protocol: "oidc" as const, config: OidcConfigSchema.parse(row.config) };
}

export type SsoConnection = ReturnType<typeof parseConnection>;

export function emailBelongsToDomain(email: string, hostname: string): boolean {
  const host = email.slice(email.lastIndexOf("@") + 1);
  return host === hostname || host.endsWith(`.${hostname}`);
}

export function ssoLoginPath(vendorSlug: string): string {
  return `/dashboard/sso/${vendorSlug}`;
}

async function connectionDomains(db: BaseDeps["db"], connectionIds: string[]) {
  if (connectionIds.length === 0) {
    return [];
  }
  return db
    .select({
      connectionId: ssoConnectionDomains.ssoConnectionId,
      id: domains.id,
      hostname: domains.hostname,
      verifiedAt: domains.verifiedAt,
    })
    .from(ssoConnectionDomains)
    .innerJoin(
      domains,
      and(eq(domains.id, ssoConnectionDomains.domainId), eq(domains.vendorId, ssoConnectionDomains.vendorId)),
    )
    .where(inArray(ssoConnectionDomains.ssoConnectionId, connectionIds))
    .orderBy(asc(domains.hostname));
}

function isConnectionTested(connection: SsoConnection) {
  return (
    connection.lastTestPassedAt !== null &&
    (connection.identityChangedAt === null || connection.lastTestPassedAt >= connection.identityChangedAt)
  );
}

function connectionView(
  deps: Pick<BaseDeps, "config">,
  connection: SsoConnection,
  attached: Awaited<ReturnType<typeof connectionDomains>>,
) {
  const publicUrl = deps.config.MARQUEKEY_PUBLIC_URL;
  const common = {
    id: connection.id,
    name: connection.name,
    status: connection.status,
    allowMissingEmailVerified: connection.config.allowMissingEmailVerified,
    jitProvisioning: connection.jitProvisioning,
    domains: attached
      .filter((domain) => domain.connectionId === connection.id)
      .map((domain) => ({ id: domain.id, hostname: domain.hostname, isVerified: domain.verifiedAt !== null })),
    isTested: isConnectionTested(connection),
    lastTestPassedAt: connection.lastTestPassedAt?.toISOString() ?? null,
    identityChangedAt: connection.identityChangedAt?.toISOString() ?? null,
    firstActivatedAt: connection.firstActivatedAt?.toISOString() ?? null,
    createdAt: connection.createdAt.toISOString(),
  };
  if (connection.protocol === "saml") {
    const config = connection.config;
    return {
      ...common,
      protocol: "saml" as const,
      idpEntityId: config.idpEntityId,
      idpSsoUrl: config.idpSsoUrl,
      idpCertificates: config.idpCertificates.map(describeCertificate),
      nameIdFormat: config.nameIdFormat,
      emailAttribute: config.emailAttribute,
      nameAttribute: config.nameAttribute,
      requireMfaContext: config.requireMfaContext,
      spEntityId: samlMetadataUrl(publicUrl, connection.id),
      spMetadataUrl: samlMetadataUrl(publicUrl, connection.id),
      acsUrl: samlAcsUrl(publicUrl, connection.id),
    };
  }
  const config = connection.config;
  return {
    ...common,
    protocol: "oidc" as const,
    issuer: config.issuer,
    clientId: config.clientId,
    scopes: config.scopes,
    emailClaim: config.emailClaim,
    nameClaim: config.nameClaim,
    tenantRestriction: config.tenantRestriction,
    mfaAcrValues: config.mfaAcrValues,
    redirectUrl: oidcRedirectUri(publicUrl, connection.id),
  };
}

async function lockConnection(tx: Tx, vendorId: string, id: string) {
  const [row] = await tx
    .select()
    .from(ssoConnections)
    .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, vendorId)))
    .for("update");
  if (!row) {
    throw new AppError("not_found", CONNECTION_NOT_FOUND);
  }
  return parseConnection(row);
}

async function attachDomains(tx: Tx, vendorId: string, connectionId: string, domainIds: string[]) {
  const unique = [...new Set(domainIds)];
  if (unique.length === 0) {
    return;
  }
  const found = await tx
    .select()
    .from(domains)
    .where(and(eq(domains.vendorId, vendorId), inArray(domains.id, unique)));
  const missing = unique.find((id) => !found.some((domain) => domain.id === id));
  if (missing) {
    throw new AppError(
      "not_found",
      defineMessage("domainIds: domain {missing} not found"),
      { missing },
      { setting: "domainIds" },
    );
  }
  const unverified = found.find((domain) => domain.verifiedAt === null);
  if (unverified) {
    throw new AppError(
      "sso_domain_not_verified",
      defineMessage("domainIds: {hostname} is not verified"),
      {
        hostname: unverified.hostname,
      },
      { setting: "domainIds" },
    );
  }
  const taken = await tx
    .select({ connectionId: ssoConnectionDomains.ssoConnectionId })
    .from(ssoConnectionDomains)
    .where(inArray(ssoConnectionDomains.domainId, unique));
  if (taken.some((row) => row.connectionId !== connectionId)) {
    throw new AppError("sso_domain_taken", defineMessage("a domain belongs to another SSO connection"));
  }
  await tx
    .insert(ssoConnectionDomains)
    .values(unique.map((domainId) => ({ vendorId, ssoConnectionId: connectionId, domainId })))
    .onConflictDoNothing();
}

export async function hasSsoConnection(tx: Tx, domain: { id: string; vendorId: string }) {
  const [attached] = await tx
    .select({ connectionId: ssoConnectionDomains.ssoConnectionId })
    .from(ssoConnectionDomains)
    .where(and(eq(ssoConnectionDomains.domainId, domain.id), eq(ssoConnectionDomains.vendorId, domain.vendorId)));
  return Boolean(attached);
}

export async function clearDomainIdentities(
  tx: Tx,
  deps: Pick<BaseDeps, "now">,
  actor: Actor,
  domain: { id: string; hostname: string; vendorId: string },
  reason: "domain_removed" | "domain_deleted",
) {
  const [attached] = await tx
    .select({ connectionId: ssoConnectionDomains.ssoConnectionId })
    .from(ssoConnectionDomains)
    .where(and(eq(ssoConnectionDomains.domainId, domain.id), eq(ssoConnectionDomains.vendorId, domain.vendorId)));
  if (!attached) {
    return 0;
  }
  const identities = await tx
    .select({ userId: ssoIdentities.userId })
    .from(ssoIdentities)
    .innerJoin(users, eq(users.id, ssoIdentities.userId))
    .where(
      and(
        eq(ssoIdentities.vendorId, domain.vendorId),
        eq(ssoIdentities.ssoConnectionId, attached.connectionId),
        sql`(split_part(${users.email}, '@', 2) = ${domain.hostname}
          or split_part(${users.email}, '@', 2) like ${`%.${domain.hostname}`})`,
      ),
    );
  const userIds = identities.map((identity) => identity.userId);
  if (userIds.length === 0) {
    return 0;
  }
  await tx
    .delete(ssoIdentities)
    .where(
      and(
        eq(ssoIdentities.vendorId, domain.vendorId),
        eq(ssoIdentities.ssoConnectionId, attached.connectionId),
        inArray(ssoIdentities.userId, userIds),
      ),
    );
  await revokeConnectionSessions(tx, attached.connectionId, userIds);
  await recordEvent(tx, actor, {
    action: "sso.identities_cleared",
    vendorId: domain.vendorId,
    at: deps.now(),
    data: { connectionId: attached.connectionId, reason, hostname: domain.hostname, count: userIds.length },
  });
  return userIds.length;
}

export async function listConnections(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "sso_");
  const rows = await deps.db
    .select()
    .from(ssoConnections)
    .where(and(eq(ssoConnections.vendorId, principal.vendorId), afterPosition(window, CONNECTIONS_ORDER)))
    .orderBy(...orderOf(CONNECTIONS_ORDER))
    .limit(window.limit + 1);
  const attached = await connectionDomains(
    deps.db,
    rows.map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => connectionView(deps, parseConnection(row), attached),
  );
}

export async function getConnection(deps: BaseDeps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(ssoConnections)
    .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, principal.vendorId)));
  if (!row) {
    throw new AppError("not_found", CONNECTION_NOT_FOUND);
  }
  return connectionView(deps, parseConnection(row), await connectionDomains(deps.db, [id]));
}

const NEEDS_METADATA = defineMessage("idpMetadataUrl: send the metadata URL or paste the metadata XML");

function invalidIssues(error: z.ZodError, setting?: string): AppError {
  const issues = error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  return new AppError(
    "invalid_request",
    PLAIN_DETAIL,
    { detail: issues.join("; ") },
    setting ? { setting } : undefined,
  );
}

async function prepareSamlConfig(deps: Deps, previous: SamlConfig | null, input: ConnectionInput) {
  if (input.idpMetadataXml && input.idpMetadataUrl) {
    throw new AppError(
      "invalid_request",
      defineMessage("idpMetadataXml: send the metadata or its URL, not both"),
      {},
      { setting: "idpMetadataXml" },
    );
  }
  const metadataXml = input.idpMetadataUrl ? await fetchIdpMetadata(deps, input.idpMetadataUrl) : input.idpMetadataXml;
  const metadataField = input.idpMetadataUrl ? "idpMetadataUrl" : "idpMetadataXml";
  const fromMetadata = metadataXml ? parseIdpMetadata(metadataXml, metadataField) : null;
  const parsed = SamlConfigSchema.safeParse({
    idpEntityId: input.idpEntityId ?? fromMetadata?.idpEntityId ?? previous?.idpEntityId,
    idpSsoUrl: input.idpSsoUrl ?? fromMetadata?.idpSsoUrl ?? previous?.idpSsoUrl,
    idpCertificates:
      input.idpCertificates?.map(normalizeCertificate) ?? fromMetadata?.idpCertificates ?? previous?.idpCertificates,
    nameIdFormat: input.nameIdFormat ?? previous?.nameIdFormat ?? "persistent",
    emailAttribute: input.emailAttribute ?? previous?.emailAttribute ?? "email",
    nameAttribute: input.nameAttribute ?? previous?.nameAttribute ?? "name",
    wantAssertionsSigned: true,
    allowMissingEmailVerified: input.allowMissingEmailVerified ?? previous?.allowMissingEmailVerified ?? false,
    requireMfaContext: input.requireMfaContext ?? previous?.requireMfaContext ?? [],
  });
  if (!parsed.success) {
    if (!metadataXml && !input.idpEntityId && !previous) {
      throw new AppError("invalid_request", NEEDS_METADATA, {}, { setting: "idpMetadataUrl" });
    }
    throw invalidIssues(parsed.error, metadataXml ? metadataField : undefined);
  }
  const config = parsed.data;
  const ssoUrl = new URL(config.idpSsoUrl);
  if (ssoUrl.protocol !== "https:" && !deps.outbound.allowsPlainHttp(ssoUrl)) {
    throw new AppError(
      "invalid_request",
      defineMessage("idpSsoUrl: the identity provider must use https"),
      {},
      { setting: "idpSsoUrl" },
    );
  }
  return {
    config,
    settings: config as Record<string, unknown>,
    clientSecret: null,
    identityFields: SAML_IDENTITY_FIELDS as readonly string[],
    event: { issuer: config.idpEntityId, clientId: null },
  };
}

async function prepareOidcConfig(deps: Deps, previous: OidcConfig | null, input: ConnectionInput) {
  const current = previous ?? { ...DEFAULT_SETTINGS, issuer: input.issuer ?? "", clientId: input.clientId ?? "" };
  const tenantRestriction = input.tenantRestriction === undefined ? current.tenantRestriction : input.tenantRestriction;
  const parsed = OidcSettingsSchema.safeParse({
    issuer: input.issuer ?? current.issuer,
    clientId: input.clientId ?? current.clientId,
    scopes: input.scopes ?? current.scopes,
    emailClaim: input.emailClaim ?? current.emailClaim,
    nameClaim: input.nameClaim ?? current.nameClaim,
    tenantRestriction: tenantRestriction?.hd ? { hd: tenantRestriction.hd } : null,
    allowMissingEmailVerified: input.allowMissingEmailVerified ?? current.allowMissingEmailVerified,
    mfaAcrValues: input.mfaAcrValues ?? current.mfaAcrValues,
  });
  if (!parsed.success) {
    throw invalidIssues(parsed.error);
  }
  const settings = checkIssuerRules(parsed.data);
  const isSameProvider = previous?.issuer === settings.issuer && previous.clientId === settings.clientId;
  const discovery = previous && isSameProvider ? previous.discovery : await discoverOidc(deps, settings);
  const config: OidcConfig = { ...settings, discovery };
  return {
    config,
    settings: settings as Record<string, unknown>,
    clientSecret: input.clientSecret ?? null,
    identityFields: OIDC_IDENTITY_FIELDS as readonly string[],
    event: { issuer: config.issuer, clientId: config.clientId },
  };
}

function prepareConfig(deps: Deps, current: SsoConnection | null, input: ConnectionInput) {
  if (current && current.protocol !== input.protocol) {
    throw new AppError(
      "invalid_request",
      defineMessage("protocol: the protocol of a connection cannot change"),
      {},
      { setting: "protocol" },
    );
  }
  if (input.protocol === "saml") {
    return prepareSamlConfig(deps, current?.protocol === "saml" ? current.config : null, input);
  }
  return prepareOidcConfig(deps, current?.protocol === "oidc" ? current.config : null, input);
}

export async function createConnection(deps: Deps, principal: Principal, input: ConnectionInput & { name: string }) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  const id = newId("sso_", now);
  const prepared = await prepareConfig(deps, null, input);
  await deps.db.transaction(async (tx) => {
    const vendorId = principal.vendorId;
    const secretsEnc = prepared.clientSecret
      ? await deps.secrets.seal(tx, { vendorId }, prepared.clientSecret, ssoSecretAad({ vendorId, id }))
      : null;
    await tx.insert(ssoConnections).values({
      id,
      vendorId,
      protocol: input.protocol,
      name: input.name,
      config: prepared.config,
      secretsEnc,
      jitProvisioning: input.jitProvisioning ?? true,
      createdAt: now,
    });
    await attachDomains(tx, vendorId, id, input.domainIds ?? []);
    await recordEvent(tx, actorOf(principal), {
      action: "sso.connection_created",
      vendorId,
      at: now,
      data: { connectionId: id, name: input.name, protocol: input.protocol, ...prepared.event },
    });
  });
  return getConnection(deps, principal, id);
}

export async function updateConnection(deps: Deps, principal: Principal, id: string, input: ConnectionInput) {
  await assertOwnerProof(deps, principal);
  const [row] = await deps.db
    .select()
    .from(ssoConnections)
    .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, principal.vendorId)));
  if (!row) {
    throw new AppError("not_found", CONNECTION_NOT_FOUND);
  }
  const { config, settings, clientSecret, identityFields } = await prepareConfig(deps, parseConnection(row), input);
  await deps.db.transaction(async (tx) => {
    const vendorId = principal.vendorId;
    const current = await lockConnection(tx, vendorId, id);
    if (!isDeepStrictEqual(current.config, parseConnection(row).config) || current.secretsEnc !== row.secretsEnc) {
      throw new AppError(
        "sso_connection_changed",
        defineMessage("the SSO connection changed while you were editing it; reload it and try again"),
      );
    }
    const actor = actorOf(principal);
    const before = current.config as Record<string, unknown>;
    const changed = Object.keys(settings).filter((key) => !isDeepStrictEqual(before[key], settings[key]));
    const isIdentityChange = changed.some((key) => identityFields.includes(key));
    const now = deps.now();
    const secretsEnc = clientSecret
      ? await deps.secrets.seal(tx, { vendorId }, clientSecret, ssoSecretAad({ vendorId, id }))
      : current.secretsEnc;
    await tx
      .update(ssoConnections)
      .set({
        name: input.name ?? current.name,
        config,
        secretsEnc,
        jitProvisioning: input.jitProvisioning ?? current.jitProvisioning,
        ...(isIdentityChange ? { status: "draft" as const, identityChangedAt: now, lastTestPassedAt: null } : {}),
      })
      .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, vendorId)));
    if (isIdentityChange) {
      forgetJwksCache(id);
      const cleared = await tx
        .delete(ssoIdentities)
        .where(and(eq(ssoIdentities.vendorId, vendorId), eq(ssoIdentities.ssoConnectionId, id)))
        .returning({ userId: ssoIdentities.userId });
      await revokeConnectionSessions(tx, id);
      await recordEvent(tx, actor, {
        action: "sso.identities_cleared",
        vendorId,
        at: now,
        data: { connectionId: id, reason: "identity_changed", hostname: null, count: cleared.length },
      });
    }
    if (input.domainIds) {
      const removed = await tx
        .select({ id: domains.id, hostname: domains.hostname, vendorId: domains.vendorId })
        .from(ssoConnectionDomains)
        .innerJoin(domains, eq(domains.id, ssoConnectionDomains.domainId))
        .where(
          and(
            eq(ssoConnectionDomains.vendorId, vendorId),
            eq(ssoConnectionDomains.ssoConnectionId, id),
            input.domainIds.length ? notInArray(ssoConnectionDomains.domainId, input.domainIds) : undefined,
          ),
        );
      for (const domain of removed) {
        await clearDomainIdentities(tx, deps, actor, domain, "domain_removed");
        await tx
          .delete(ssoConnectionDomains)
          .where(and(eq(ssoConnectionDomains.vendorId, vendorId), eq(ssoConnectionDomains.domainId, domain.id)));
      }
      await attachDomains(tx, vendorId, id, input.domainIds);
    }
    await recordEvent(tx, actor, {
      action: "sso.connection_updated",
      vendorId,
      at: now,
      data: {
        connectionId: id,
        name: input.name ?? current.name,
        changed,
        secretChanged: clientSecret !== null,
        identityChanged: isIdentityChange,
        allowMissingEmailVerified: config.allowMissingEmailVerified,
        jitProvisioning: input.jitProvisioning ?? current.jitProvisioning,
        domainIds: input.domainIds ?? null,
      },
    });
  });
  return getConnection(deps, principal, id);
}

export async function activateConnection(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    const connection = await lockConnection(tx, principal.vendorId, id);
    if (connection.status === "active") {
      return;
    }
    if (!isConnectionTested(connection)) {
      throw new AppError(
        "sso_connection_not_ready",
        defineMessage("test the connection after its last identity change before activating it"),
      );
    }
    const verified = (await connectionDomains(tx, [id])).filter((domain) => domain.verifiedAt !== null);
    if (verified.length === 0) {
      throw new AppError(
        "sso_connection_not_ready",
        defineMessage("add at least one verified domain to the connection before activating it"),
      );
    }
    await tx
      .update(ssoConnections)
      .set({ status: "active", firstActivatedAt: connection.firstActivatedAt ?? deps.now() })
      .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, principal.vendorId)));
    await recordEvent(tx, actorOf(principal), {
      action: "sso.connection_activated",
      vendorId: principal.vendorId,
      at: deps.now(),
      data: { connectionId: id, name: connection.name, isFirstActivation: connection.firstActivatedAt === null },
    });
  });
  return getConnection(deps, principal, id);
}

export async function disableConnection(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    const connection = await lockConnection(tx, principal.vendorId, id);
    if (connection.status === "disabled") {
      return;
    }
    await tx
      .update(ssoConnections)
      .set({ status: "disabled" })
      .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, principal.vendorId)));
    const revoked = await revokeConnectionSessions(tx, id);
    await recordEvent(tx, actorOf(principal), {
      action: "sso.connection_disabled",
      vendorId: principal.vendorId,
      at: deps.now(),
      data: { connectionId: id, name: connection.name, sessionsRevoked: revoked },
    });
  });
  return getConnection(deps, principal, id);
}

export async function deleteConnection(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    const connection = await lockConnection(tx, principal.vendorId, id);
    await tx.update(users).set({ provisionedByConnectionId: null }).where(eq(users.provisionedByConnectionId, id));
    await tx
      .delete(ssoConnections)
      .where(and(eq(ssoConnections.id, id), eq(ssoConnections.vendorId, principal.vendorId)));
    await recordEvent(tx, actorOf(principal), {
      action: "sso.connection_deleted",
      vendorId: principal.vendorId,
      at: deps.now(),
      data: { connectionId: id, name: connection.name },
    });
  });
  forgetJwksCache(id);
  return { status: true as const };
}

export async function samlMetadataOf(deps: BaseDeps, connectionId: string): Promise<string> {
  const [row] = await deps.db.select().from(ssoConnections).where(eq(ssoConnections.id, connectionId));
  const connection = row ? parseConnection(row) : null;
  if (connection?.protocol !== "saml") {
    throw new AppError("not_found", defineMessage("SAML connection not found"));
  }
  return samlServiceProviderMetadata(deps, connection);
}

export async function readConnectionTest(deps: BaseDeps, principal: Principal, requestId: string) {
  const [row] = await deps.db
    .delete(ssoAuthRequests)
    .where(
      and(
        eq(ssoAuthRequests.id, requestId),
        eq(ssoAuthRequests.vendorId, principal.vendorId),
        eq(ssoAuthRequests.purpose, "test"),
        or(isNotNull(ssoAuthRequests.resultSubject), isNotNull(ssoAuthRequests.resultError)),
        isNull(ssoAuthRequests.samlRequestId),
      ),
    )
    .returning();
  if (!row) {
    throw new AppError("not_found", defineMessage("this test result was already read or has expired"));
  }
  const attached = await connectionDomains(deps.db, [row.ssoConnectionId]);
  const email = row.resultEmail;
  return {
    passed: row.resultError === null,
    error: row.resultError,
    subject: row.resultSubject,
    email,
    name: row.resultName,
    emailVerified: row.resultEmailVerified,
    idpMfa: row.resultIdpMfa ?? false,
    emailInDomains:
      email !== null &&
      attached.some((domain) => domain.verifiedAt !== null && emailBelongsToDomain(email, domain.hostname)),
    claims: ClaimsSchema.parse(row.resultClaims ?? {}),
    testedAt: row.createdAt.toISOString(),
  };
}

async function throttleDiscovery(deps: BaseDeps, ip: string) {
  const limit = await perMinute(deps.db, "sso.discoveriesPerIpPerMinute");
  await enforceRateLimit(deps.db, `sso-discovery:ip:${rateLimitAddress(ip)}`, limit, deps.now());
}

export async function discoverSsoForEmail(deps: BaseDeps, input: { email: string; ip: string }) {
  await throttleDiscovery(deps, input.ip);
  const email = input.email.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at <= 0) {
    return { items: [] };
  }
  const labels = email.slice(at + 1).split(".");
  const hosts = labels.map((_, index) => labels.slice(index).join(".")).filter((host) => host.length > 0);
  if (hosts.length === 0) {
    return { items: [] };
  }
  const matching = await deps.db
    .select({ connectionId: ssoConnections.id, name: ssoConnections.name })
    .from(ssoConnectionDomains)
    .innerJoin(domains, eq(domains.id, ssoConnectionDomains.domainId))
    .innerJoin(ssoConnections, eq(ssoConnections.id, ssoConnectionDomains.ssoConnectionId))
    .innerJoin(vendors, eq(vendors.id, ssoConnections.vendorId))
    .where(
      and(
        inArray(domains.hostname, hosts),
        isNotNull(domains.verifiedAt),
        eq(ssoConnections.status, "active"),
        isNotDeletedVendor,
      ),
    )
    .orderBy(asc(ssoConnections.name), asc(ssoConnections.id));
  const seen = new Set<string>();
  return {
    items: matching.flatMap((item) => {
      if (seen.has(item.connectionId)) {
        return [];
      }
      seen.add(item.connectionId);
      return [{ connectionId: item.connectionId, name: item.name }];
    }),
  };
}

export async function discoverSsoForVendor(deps: BaseDeps, input: { slug: string; ip: string }) {
  await throttleDiscovery(deps, input.ip);
  const rows = await deps.db
    .select({ connectionId: ssoConnections.id, name: ssoConnections.name })
    .from(ssoConnections)
    .innerJoin(vendors, eq(vendors.id, ssoConnections.vendorId))
    .where(and(eq(vendors.slug, input.slug), isNotDeletedVendor, eq(ssoConnections.status, "active")))
    .orderBy(asc(ssoConnections.name));
  return { items: rows };
}

async function isInVendorSsoDomains(db: BaseDeps["db"], vendorId: string, email: string) {
  const rows = await db
    .select({ hostname: domains.hostname })
    .from(ssoConnectionDomains)
    .innerJoin(domains, eq(domains.id, ssoConnectionDomains.domainId))
    .innerJoin(ssoConnections, eq(ssoConnections.id, ssoConnectionDomains.ssoConnectionId))
    .where(
      and(eq(ssoConnections.vendorId, vendorId), eq(ssoConnections.status, "active"), isNotNull(domains.verifiedAt)),
    );
  return rows.some((row) => emailBelongsToDomain(email, row.hostname));
}

async function storedSsoRequired(deps: Pick<BaseDeps, "db">, vendorId: string) {
  const [policy] = await deps.db
    .select({ ssoRequired: authPolicies.ssoRequired })
    .from(authPolicies)
    .where(eq(authPolicies.vendorId, vendorId));
  return policy?.ssoRequired ?? false;
}

export async function assertSsoAccess(
  deps: LicenseDeps,
  session: AccessSession,
  access: { vendorId: string; role: Role | null; ssoRequired?: boolean },
) {
  if (session.authMethod === "sso") {
    const [connection] = await deps.db
      .select({ vendorId: ssoConnections.vendorId })
      .from(ssoConnections)
      .where(eq(ssoConnections.id, session.ssoConnectionId ?? ""));
    if (connection?.vendorId !== access.vendorId) {
      throw await ownLoginRequired(deps, access.vendorId);
    }
    return;
  }
  const ssoRequired = access.ssoRequired ?? (await storedSsoRequired(deps, access.vendorId));
  if (!ssoRequired || access.role === "owner") {
    return;
  }
  if ((await capabilityStatus(deps, "auth.sso", access.vendorId)) !== "enabled") {
    return;
  }
  if (!(await isInVendorSsoDomains(deps.db, access.vendorId, session.user.email))) {
    return;
  }
  const [vendor] = await deps.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, access.vendorId));
  throw new AppError(
    "sso_required",
    defineMessage("this vendor requires signing in with its SSO"),
    {},
    {
      ssoLoginPath: ssoLoginPath(vendor?.slug ?? ""),
    },
  );
}

async function ownLoginRequired(deps: Pick<BaseDeps, "db">, vendorId: string) {
  const [vendor] = await deps.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return new AppError(
    "own_login_required",
    defineMessage("this session comes from the SSO of another vendor; sign in with your own method or with its SSO"),
    {},
    { ssoLoginPath: ssoLoginPath(vendor?.slug ?? "") },
  );
}

export async function assertSsoRequirementPossible(tx: Tx, vendorId: string) {
  const [active] = await tx
    .select({ id: ssoConnections.id })
    .from(ssoConnections)
    .where(and(eq(ssoConnections.vendorId, vendorId), eq(ssoConnections.status, "active")))
    .limit(1);
  if (!active) {
    throw new AppError("sso_connection_required", defineMessage("activate an SSO connection before requiring SSO"));
  }
}

export async function isOwnedBySsoConnection(db: BaseDeps["db"], email: string): Promise<boolean> {
  const [user] = await db
    .select({ connectionId: ssoConnections.id })
    .from(users)
    .innerJoin(ssoConnections, eq(ssoConnections.id, users.provisionedByConnectionId))
    .where(eq(users.email, email));
  return Boolean(user);
}

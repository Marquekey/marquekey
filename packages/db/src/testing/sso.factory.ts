import { drizzle } from "drizzle-orm/postgres-js";
import { ssoAuthRequests, ssoConnectionDomains, ssoConnections, ssoIdentities } from "../enterprise/sso/sso.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type SsoConnectionRow = typeof ssoConnections.$inferInsert;
export type SsoConnectionDomainRow = typeof ssoConnectionDomains.$inferInsert;
export type SsoIdentityRow = typeof ssoIdentities.$inferInsert;
export type SsoAuthRequestRow = typeof ssoAuthRequests.$inferInsert;

export const makeSsoConnection = defineFactory<SsoConnectionRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "sso_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      protocol: "oidc",
      name: `SSO ${id}`,
      status: "active",
      config: {
        issuer: "https://idp.example.test",
        clientId: "fixture-client",
        scopes: ["openid", "email", "profile"],
        emailClaim: "email",
        nameClaim: "name",
        tenantRestriction: null,
        allowMissingEmailVerified: false,
        mfaAcrValues: [],
        discovery: {
          authorizationEndpoint: "https://idp.example.test/authorize",
          tokenEndpoint: "https://idp.example.test/token",
          jwksUri: "https://idp.example.test/jwks",
          tokenEndpointAuthMethods: ["client_secret_basic"],
          issParameterSupported: true,
          idTokenSigningAlgs: ["RS256"],
        },
      },
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(ssoConnections).values(row);
  },
});

export const makeSsoConnectionDomain = defineFactory<SsoConnectionDomainRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    ssoConnectionId: fixtureId(ctx.random, "sso_"),
    domainId: fixtureId(ctx.random, "dom_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(ssoConnectionDomains).values(row);
  },
});

export const makeSsoIdentity = defineFactory<SsoIdentityRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    ssoConnectionId: fixtureId(ctx.random, "sso_"),
    subject: `subject-${ctx.random.bytes(6).toString("hex")}`,
    userId: fixtureId(ctx.random, "usr_"),
    createdByConnection: true,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(ssoIdentities).values(row);
  },
});

export const makeSsoAuthRequest = defineFactory<SsoAuthRequestRow>({
  build: (ctx, overrides) => {
    const now = new Date();
    return {
      id: fixtureId(ctx.random, "ssi_"),
      vendorId: ctx.tenant.vendorId,
      ssoConnectionId: fixtureId(ctx.random, "sso_"),
      purpose: "login",
      browserBindingHash: ctx.random.bytes(32).toString("hex"),
      oidcState: ctx.random.bytes(16).toString("base64url"),
      returnPath: "/dashboard",
      createdAt: now,
      expiresAt: new Date(now.getTime() + 600_000),
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(ssoAuthRequests).values(row);
  },
});

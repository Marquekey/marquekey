import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { AUTH_METHODS } from "@marquekey/db/sessions";
import { ROLES } from "@marquekey/platform/roles";

export const ClientReportSchema = z
  .strictObject({
    clientName: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    clientVersion: z.string().min(1).max(40),
    hostname: z.string().min(1).max(253),
    os: z.string().min(1).max(20),
    arch: z.string().min(1).max(20),
    requestedMode: liveOrTestSchema.default("test"),
  })
  .openapi("CliClientReport", {
    example: { clientName: "marquekey", clientVersion: "1.0.0", hostname: "laptop", os: "darwin", arch: "arm64" },
  });
export type ClientReport = z.infer<typeof ClientReportSchema>;

export const UserCodeSchema = z
  .strictObject({ userCode: z.string().min(8).max(20) })
  .openapi("CliUserCode", { example: { userCode: "BCDF-GHJK" } });

export const CliInfoSchema = z
  .object({ api: z.literal("v1"), minimumCliVersion: z.string(), install: z.null() })
  .openapi("CliInfo");

const CliFileSchema = z.object({ url: z.string(), sha256: z.string() });

export const CliUpdateSchema = z
  .object({
    serverVersion: z.string(),
    latest: z
      .object({
        version: z.string(),
        minimumServerVersion: z.string(),
        files: z.record(z.string(), CliFileSchema),
        manifestUrl: z.string(),
        signatureUrl: z.string(),
      })
      .nullable(),
    reason: z.enum(["updates_disabled", "origin_unreachable", "no_compatible_cli"]).nullable(),
  })
  .openapi("CliUpdate");

export const CurrentCredentialSchema = z
  .object({
    kind: z.enum(["api_key", "cli_session", "session"]),
    user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
    vendor: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    role: z.enum(ROLES).nullable(),
    mode: z.string(),
    modeMax: liveOrTestSchema.nullable(),
    serverVersion: z.string(),
    expiresAt: z.string().nullable(),
    keyDetail: z
      .object({
        id: z.string(),
        name: z.string(),
        keyPrefix: z.string(),
        scopes: z.array(z.string()),
        expiresAt: z.string().nullable(),
      })
      .optional(),
    session: z
      .object({
        id: z.string(),
        expiresAt: z.string(),
        idleExpiresAt: z.string(),
        authMethod: z.enum(AUTH_METHODS),
        reauthenticatedAt: z.string().nullable(),
        emailLogin: z.boolean(),
        pendingReauth: z.boolean(),
      })
      .optional(),
  })
  .openapi("CurrentCredential");

export const CliLoginStartSchema = z
  .object({
    userCode: z.string(),
    verificationUrl: z.string(),
    requestedMode: liveOrTestSchema,
    expiresAt: z.string(),
    intervalSeconds: z.number().int(),
  })
  .openapi("CliLoginStart");

export const CliLoginTokenSchema = z
  .object({
    status: z.enum(["pending", "approved"]),
    token: z.string().optional(),
    session: z.object({ id: z.string(), modeMax: liveOrTestSchema, expiresAt: z.string() }).optional(),
  })
  .openapi("CliLoginTokenOneTimeSecret");

export const CliLoginViewSchema = z
  .object({
    id: z.string(),
    clientName: z.string(),
    clientVersion: z.string(),
    hostname: z.string(),
    os: z.string(),
    arch: z.string(),
    approximateIp: z.string().nullable(),
    isOtherIp: z.boolean(),
    requestedMode: liveOrTestSchema,
    requestedAt: z.string(),
    expiresAt: z.string(),
  })
  .openapi("CliLogin");

export const CliReauthRequestSchema = z
  .object({ id: z.string(), confirmationUrl: z.string(), expiresAt: z.string(), intervalSeconds: z.number().int() })
  .openapi("CliReauthRequest");

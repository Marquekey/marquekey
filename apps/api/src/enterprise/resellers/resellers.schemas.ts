import { z } from "@hono/zod-openapi";
import { RESELLER_ISSUER_STATUSES, RESELLER_MEMBER_ROLES } from "@marquekey/db/enterprise/resellers";
import { RESELLER_STATUSES, RESELLER_TOPOLOGIES, RESELLER_VENDOR_ACCESS } from "@marquekey/db/resellers";
import { ANY_FEATURE, FORMAT_LIMITS } from "@marquekey/format/schemas";
import { DOCUMENT_SECONDS_MAX, DOCUMENT_SECONDS_MIN } from "@marquekey/platform/licenses/licenses.settings";
import { idSchema } from "../../infra/http.ts";

const PLAN_OR_TERMS = "send a planId, or a topology and a ceiling";

const CODE = z.string().min(1).max(64);

export const SLUG = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(40);

export const JWS_MAX_BYTES = FORMAT_LIMITS.jwsBytes;

export const ResellerCeiling = z
  .strictObject({
    features: z
      .array(z.union([CODE, z.literal(ANY_FEATURE)]))
      .max(FORMAT_LIMITS.features)
      .refine((features) => new Set(features).size === features.length),
    limits: z
      .record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))
      .refine((limits) => Object.keys(limits).length <= FORMAT_LIMITS.limits),
    mdl: z.number().int().min(DOCUMENT_SECONDS_MIN).max(DOCUMENT_SECONDS_MAX).optional(),
    mac: z.number().int().min(1).max(1_000_000_000).optional(),
  })
  .openapi("ResellerCeiling", {
    description:
      "features: product feature codes or * for all; limits: maximum per limit; mdl: longest document life in seconds; mac: most activations per license",
    example: { features: ["sso"], limits: { seats: 50 }, mdl: 2_592_000, mac: 10 },
  });

export type ResellerCeilingInput = z.infer<typeof ResellerCeiling>;

const ResellerIssuerSummary = z
  .object({
    kid: z.string(),
    status: z.enum(RESELLER_ISSUER_STATUSES),
    nbf: z.string().nullable(),
    exp: z.string().nullable(),
  })
  .openapi("ResellerIssuerSummary");

export const Reseller = z
  .object({
    id: z.string(),
    productId: z.string(),
    mode: z.string(),
    slug: z.string(),
    name: z.string(),
    topology: z.enum(RESELLER_TOPOLOGIES),
    status: z.enum(RESELLER_STATUSES),
    vendorAccess: z.enum(RESELLER_VENDOR_ACCESS),
    ceiling: ResellerCeiling,
    planId: z.string().nullable(),
    srcHostId: z.string().nullable(),
    reportPullUrl: z.string().nullable(),
    contactEmail: z.string(),
    createdAt: z.string(),
    issuer: ResellerIssuerSummary.nullable(),
    cutoffAt: z.string().nullable(),
  })
  .openapi("Reseller", {
    description:
      "cutoffAt: with its own server, the moment its licenses stop working if no certificate follows the active one",
  });

export const ResellerCreated = Reseller.extend({ exchangeToken: z.string().nullable() }).openapi(
  "ResellerCreatedOneTimeSecret",
  {
    description: "exchangeToken is shown once, for a reseller with its own server",
  },
);

export const ResellerCreate = z
  .strictObject({
    productId: idSchema(),
    slug: SLUG,
    name: z.string().trim().min(1).max(120),
    topology: z.enum(RESELLER_TOPOLOGIES).optional(),
    contactEmail: z.email().max(320),
    ceiling: ResellerCeiling.optional(),
    planId: idSchema().optional(),
  })
  .refine((input) => input.planId !== undefined || (input.topology !== undefined && input.ceiling !== undefined), {
    message: PLAN_OR_TERMS,
  })
  .openapi("ResellerInput", {
    description:
      "With planId the topology and the ceiling come from a reseller plan, whatever the body says, and the contact is invited",
    example: {
      productId: "prod_01J...",
      slug: "acme-partners",
      name: "Acme Partners",
      topology: "tenant",
      contactEmail: "ops@marquekey.com",
      ceiling: { features: ["*"], limits: {}, mac: 10 },
    },
  });

export const ResellerPatch = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    contactEmail: z.email().max(320).optional(),
    ceiling: ResellerCeiling.optional(),
    vendorAccess: z.enum(RESELLER_VENDOR_ACCESS).optional(),
  })
  .openapi("ResellerPatch", {
    description: "vendorAccess is changed only by an admin of the reseller",
    example: { name: "Acme Partners EU" },
  });

export const ResellerIssuer = z
  .object({
    kid: z.string(),
    resellerId: z.string(),
    publicKey: z.string(),
    status: z.enum(RESELLER_ISSUER_STATUSES),
    cap: z.array(z.string()),
    nbf: z.string().nullable(),
    exp: z.string().nullable(),
    certificate: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("ResellerIssuer");

export const ResellerIssuerChange = z
  .object({ issuer: ResellerIssuer, request: z.string().nullable() })
  .openapi("ResellerIssuerChange", {
    description: "request is the issuer-request+jwt to sign in the root app (chain mode)",
  });

export const ResellerCertificateInput = z
  .strictObject({ certificate: z.string().min(1).max(JWS_MAX_BYTES) })
  .openapi("ResellerCertificateInput", { example: { certificate: "<issuer+jwt signed by the root app>" } });

export const ResellerRevoked = z
  .object({
    revokedKid: z.string(),
    activeKid: z.string().nullable(),
    seq: z.number().int().nullable(),
    reachUntil: z.string().nullable(),
  })
  .openapi("ResellerIssuerRevoked", {
    description:
      "reachUntil: with a reseller on its own server, the moment its documents stop verifying anyway: instances that never receive the revocation list work until then",
  });

export const ResellerRequestInput = z
  .strictObject({ request: z.string().min(1).max(JWS_MAX_BYTES) })
  .openapi("ResellerRequestInput", { example: { request: "<issuer-request+jwt of the reseller server>" } });

export const ResellerCertificate = z
  .object({
    resellerId: z.string(),
    productId: z.string(),
    mode: z.string(),
    kid: z.string(),
    certificate: z.string(),
    nbf: z.string(),
    exp: z.string(),
  })
  .openapi("ResellerCertificate");

export const ResellerExchangeToken = z
  .object({ exchangeToken: z.string() })
  .openapi("ResellerExchangeTokenOneTimeSecret", {
    description: "Shown once; a new token invalidates the previous one",
  });

export const ResellerMember = z
  .object({
    userId: z.string(),
    email: z.string(),
    name: z.string(),
    role: z.enum(RESELLER_MEMBER_ROLES),
    createdAt: z.string(),
  })
  .openapi("ResellerMember");

export const ResellerMemberInput = z
  .strictObject({ email: z.email().max(320), role: z.enum(RESELLER_MEMBER_ROLES) })
  .openapi("ResellerMemberInput", { example: { email: "sales@marquekey.com", role: "reseller_sales" } });

export const ResellerPlanChange = z
  .strictObject({
    planId: idSchema(),
    unitAmount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .openapi("ResellerPlanChange", {
    description: "unitAmount is the price per billing period from the next invoice; a live subscription needs it",
    example: { planId: "plan_01JB7P9K2AQ3XWZ4Y5V6T7S8R9", unitAmount: 49_900 },
  });

export const ResellerInvitation = z
  .object({
    id: z.string(),
    email: z.string(),
    role: z.enum(RESELLER_MEMBER_ROLES),
    status: z.enum(["pending", "accepted", "revoked", "expired"]),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .openapi("ResellerInvitation");

export const ResellerInvitationParams = z.object({ id: idSchema(), invitationId: idSchema() });

export const PortalReseller = z
  .object({
    id: z.string(),
    name: z.string(),
    topology: z.enum(RESELLER_TOPOLOGIES),
    status: z.enum(RESELLER_STATUSES),
    product: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
    planName: z.string().nullable(),
    certificate: z
      .object({ kid: z.string(), status: z.enum(RESELLER_ISSUER_STATUSES), exp: z.string().nullable() })
      .nullable(),
    subscription: z
      .object({ status: z.string(), currentPeriodEnd: z.string().nullable(), cancelAtPeriodEnd: z.boolean() })
      .nullable(),
    cutoffAt: z.string().nullable(),
    canUploadRequest: z.boolean(),
    canManageBilling: z.boolean(),
  })
  .openapi("PortalReseller", {
    description:
      "cutoffAt: with its own server, the moment licenses stop working if the plan ends and no certificate follows",
  });

export const PortalResellerCertificate = z
  .object({ kid: z.string(), status: z.enum(RESELLER_ISSUER_STATUSES), exp: z.string().nullable() })
  .openapi("PortalResellerCertificate");

export const ResellerKidParams = z.object({ id: idSchema(), kid: idSchema() });

export const ResellerMemberParams = z.object({ id: idSchema(), userId: idSchema() });

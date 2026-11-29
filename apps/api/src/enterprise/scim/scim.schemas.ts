import { z } from "@hono/zod-openapi";
import { defineMessage } from "@marquekey/i18n";

export const SCIM_MEDIA_TYPE = "application/scim+json";
export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const SCIM_LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const SCIM_PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const SCIM_MAX_PAGE = 100;

export const ScimBooleanSchema = z
  .union([z.boolean(), z.string().regex(/^(true|false)$/i)])
  .transform((value) => (typeof value === "boolean" ? value : value.toLowerCase() === "true"));

export const ScimUserInputSchema = z.object({
  schemas: z.array(z.string()).optional(),
  userName: z.string().trim().min(1).max(320),
  externalId: z.string().trim().min(1).max(255).nullish(),
  name: z
    .object({
      formatted: z.string().nullish(),
      givenName: z.string().nullish(),
      familyName: z.string().nullish(),
    })
    .nullish(),
  displayName: z.string().nullish(),
  active: ScimBooleanSchema.optional(),
});

export type ScimUserInput = z.infer<typeof ScimUserInputSchema>;

export const ScimPatchSchema = z.object({
  schemas: z.array(z.string()).refine((schemas) => schemas.includes(SCIM_PATCH_SCHEMA), {
    message: defineMessage("a PATCH declares the SCIM PatchOp schema").id,
  }),
  Operations: z
    .array(
      z.object({
        op: z.string().regex(/^(add|replace|remove)$/i),
        path: z.string().max(200).optional(),
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(50),
});

export type ScimPatch = z.infer<typeof ScimPatchSchema>;

export const ScimListQuerySchema = z.object({
  filter: z.string().max(500).optional(),
  startIndex: z.coerce.number().int().optional(),
  count: z.coerce.number().int().optional(),
});

export const ScimGroupListQuerySchema = ScimListQuerySchema.extend({
  excludedAttributes: z.string().max(200).optional(),
});

export const ScimGroupQuerySchema = ScimGroupListQuerySchema.pick({ excludedAttributes: true });

export const ScimGroupMembersSchema = z.array(z.object({ value: z.string().trim().min(1).max(100) })).max(1000);

export const ScimGroupInputSchema = z.object({
  schemas: z.array(z.string()).optional(),
  displayName: z.string().trim().min(1).max(100),
  externalId: z.string().trim().min(1).max(255).nullish(),
  members: ScimGroupMembersSchema.optional(),
});

export type ScimGroupInput = z.infer<typeof ScimGroupInputSchema>;

export const ScimDocumentSchema = z.record(z.string(), z.unknown());

export const ScimResourceParams = z.object({ id: z.string().min(1).max(100) });

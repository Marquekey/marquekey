import { z } from "@hono/zod-openapi";
import { liveOrTestSchema, modeSchema } from "@marquekey/contracts/primitives";
import { ISSUER_KEY_STATUSES } from "@marquekey/db/trust";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { COMPOSITE_LENGTHS } from "@marquekey/format/sign";
import { ROOT_FILE_MAX_SUBS } from "@marquekey/root-signing";
import { idSchema } from "../infra/http.ts";

export const ModeParams = z.object({ id: idSchema(), mode: modeSchema.meta({ example: "e_staging" }) });

export const LiveOrTestParams = z.object({ id: idSchema(), mode: liveOrTestSchema });

export const KidParam = z.object({ kid: idSchema() });

export const JWS_MAX_BYTES = FORMAT_LIMITS.jwsBytes;

export const ROOT_PUBLIC_KEY_MAX = "mk_pub_live_".length + COMPOSITE_LENGTHS.publicKey;

const Certificate = z
  .object({ id: z.string(), rootId: z.string(), nbf: z.string(), exp: z.string(), certificate: z.string() })
  .openapi("IssuerCertificate");

export const IssuerKey = z
  .object({
    kid: z.string(),
    productId: z.string(),
    publicKey: z.string(),
    status: z.enum(ISSUER_KEY_STATUSES),
    createdAt: z.string(),
    revokedAt: z.string().nullable(),
    current: Certificate.nullable(),
    next: Certificate.nullable(),
  })
  .openapi("IssuerKey");

export const RootFile = z
  .strictObject({
    v: z.literal(1),
    vendor: z.string().max(64),
    product: z.string().max(64),
    mode: liveOrTestSchema,
    kid: z.string().max(64),
    publicKey: z.string().max(ROOT_PUBLIC_KEY_MAX),
    privateKey: z.string().max(COMPOSITE_LENGTHS.seed),
    revocation: z.string().max(JWS_MAX_BYTES).nullable(),
    subs: z.array(z.string().max(64)).max(ROOT_FILE_MAX_SUBS),
    subKeys: z
      .record(z.string().max(64), z.string().max(64))
      .refine((keys) => Object.keys(keys).length <= ROOT_FILE_MAX_SUBS)
      .optional(),
    sig: z.string().max(COMPOSITE_LENGTHS.signature),
  })
  .openapi("RootFile");

export const ROOT_FILE_EXAMPLE = {
  v: 1,
  vendor: "<vendor id>",
  product: "<product id>",
  mode: "test",
  kid: "<thumbprint of the root>",
  publicKey: "mk_pub_test_<2646 characters>",
  privateKey: "<86 characters>",
  revocation: null,
  subs: [],
  subKeys: {},
  sig: "<4498 characters>",
} as const;

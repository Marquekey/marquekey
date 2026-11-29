import { z } from "@hono/zod-openapi";
import { liveOrTestSchema, modeSchema } from "@marquekey/contracts/primitives";
import { ISSUER_KEY_STATUSES } from "@marquekey/db/trust";
import { ROOT_FILE_MAX_SUBS } from "@marquekey/root-signing";
import { idSchema } from "../infra/http.ts";

export const ModeParams = z.object({ id: idSchema(), mode: modeSchema.meta({ example: "e_staging" }) });

export const LiveOrTestParams = z.object({ id: idSchema(), mode: liveOrTestSchema });

export const KidParam = z.object({ kid: idSchema() });

export const JWS_MAX_BYTES = 65_536;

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
    publicKey: z.string().max(64),
    privateKey: z.string().max(64),
    revocation: z.string().max(JWS_MAX_BYTES).nullable(),
    subs: z.array(z.string().max(64)).max(ROOT_FILE_MAX_SUBS),
    subKeys: z
      .record(z.string().max(64), z.string().max(64))
      .refine((keys) => Object.keys(keys).length <= ROOT_FILE_MAX_SUBS)
      .optional(),
    sig: z.string().max(128),
  })
  .openapi("RootFile");

export const ROOT_FILE_EXAMPLE = {
  v: 1,
  vendor: "<vendor id>",
  product: "<product id>",
  mode: "test",
  kid: "<thumbprint of the root>",
  publicKey: "mk_pub_test_<43 characters>",
  privateKey: "<43 characters>",
  revocation: null,
  subs: [],
  subKeys: {},
  sig: "<86 characters>",
} as const;

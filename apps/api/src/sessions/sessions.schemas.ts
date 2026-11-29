import { z } from "@hono/zod-openapi";

const base64url = z.string().regex(/^[A-Za-z0-9_-]*$/);

export const PasskeyAssertionBody = z
  .strictObject({
    id: base64url.min(1).max(1024),
    rawId: base64url.min(1).max(1024),
    type: z.literal("public-key"),
    response: z.strictObject({
      clientDataJSON: base64url.max(4096),
      authenticatorData: base64url.max(4096),
      signature: base64url.max(1024),
      userHandle: base64url.max(1024).optional(),
    }),
    clientExtensionResults: z.strictObject({}),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  })
  .openapi("PasskeyAssertion");

export type PasskeyAssertion = z.infer<typeof PasskeyAssertionBody>;

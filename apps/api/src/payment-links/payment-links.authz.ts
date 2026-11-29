import type { AuthzMatrix } from "../infra/authz.registry.ts";

const manage = { permission: "payment_links:manage", scope: "payment_links:write" } as const;

export const authz: AuthzMatrix = {
  "paymentLinks.list": manage,
  "paymentLinks.get": manage,
  "paymentLinks.create": { ...manage, writes: "mode" },
  "paymentLinks.cancel": { ...manage, writes: "mode" },
  "paymentLinks.resend": { ...manage, writes: "mode" },
};

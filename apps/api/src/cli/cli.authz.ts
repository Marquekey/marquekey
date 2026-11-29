import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "cliLogins.lookup": { permission: "cli:sign_in", writes: "live", reseller: true },
  "cliLogins.approve": { permission: "cli:sign_in", writes: "live", reseller: true },
  "cliLogins.deny": { permission: "cli:sign_in", writes: "live", reseller: true },
  "cliLogins.get": { permission: "cli:sign_in", reseller: true },
  "cliLogins.confirm": { permission: "cli:sign_in", writes: "live", reseller: true },
  "cliLogins.denyReauth": { permission: "cli:sign_in", writes: "live", reseller: true },
};

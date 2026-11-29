import { defineScopes } from "../entries.ts";

export const SCOPES = {
  ...defineScopes("03", ["reports:read"]),
  ...defineScopes("07", ["reports:advanced"]),
} as const;

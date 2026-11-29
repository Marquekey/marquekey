import { defineScopes } from "../entries.ts";

export const SCOPES = defineScopes("01", ["customers:read", "customers:write"]);

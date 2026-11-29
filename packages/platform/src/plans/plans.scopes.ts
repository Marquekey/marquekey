import { defineScopes } from "../entries.ts";

export const SCOPES = defineScopes("01", ["plans:read", "plans:write"]);

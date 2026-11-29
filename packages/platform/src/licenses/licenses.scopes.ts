import { defineScopes } from "../entries.ts";

export const SCOPES = defineScopes("01", ["licenses:read", "licenses:write", "licenses:operate"]);

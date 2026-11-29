import { defineScopes } from "../entries.ts";

export const SCOPES = defineScopes("01", ["products:read", "products:write"]);

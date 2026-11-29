import type { Policy } from "../infra/authz.ts";
import { bearerTokenOf } from "../infra/client-ip.ts";
import { resellerOfExchangeToken } from "./reseller-exchange.serve.ts";

export const requireExchangeToken: Policy = {
  name: "requireExchangeToken",
  scope: "public",
  middleware: async (c, next) => {
    const { scoped, reseller } = await resellerOfExchangeToken(c.var.deps, bearerTokenOf(c.req.raw.headers));
    c.set("deps", scoped);
    c.set("exchangeReseller", reseller);
    await next();
  },
};

export const policies = [requireExchangeToken];

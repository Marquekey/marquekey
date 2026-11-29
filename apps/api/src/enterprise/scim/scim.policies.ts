import type { Policy } from "../../infra/authz.ts";
import { authenticateScimToken } from "./scim.service.ts";

export const requireScimToken: Policy = {
  name: "requireScimToken",
  scope: "public",
  middleware: async (c, next) => {
    const { principal, deps } = await authenticateScimToken(c.var.deps, c.req.header("authorization"), {
      method: c.req.method,
    });
    c.set("deps", deps);
    c.set("scimToken", principal);
    await next();
  },
};

export const policies = [requireScimToken];

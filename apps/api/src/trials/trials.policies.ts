import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, type Policy, requireCredential } from "../infra/authz.ts";
import { AppError } from "../infra/errors.ts";

export const requireVendorTeam: Policy = {
  name: "requireVendorTeam",
  scope: "vendor",
  middleware: (c, next) =>
    requireCredential.middleware(c, async () => {
      if (currentPrincipal(c).resellerId !== null) {
        throw new AppError("forbidden", defineMessage("trials are managed by the team of the vendor"));
      }
      await next();
    }),
};

export const policies = [requireVendorTeam];

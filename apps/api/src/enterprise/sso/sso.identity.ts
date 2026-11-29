import { defineMessage } from "@marquekey/i18n";
import { roleAllows } from "@marquekey/platform/roles";
import { actorOf } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import type { IdentityExtension } from "../../infra/identity.ts";
import { ssoAuthEndpoints } from "./sso.auth.ts";
import { SSO_ERROR_PATH } from "./sso.login.ts";
import {
  assertSsoAccess,
  assertSsoRequirementPossible,
  clearDomainIdentities,
  hasSsoConnection,
  isOwnedBySsoConnection,
} from "./sso.service.ts";

export const identityExtensions: IdentityExtension[] = [
  {
    id: "sso",
    endpoints: ssoAuthEndpoints,
    redirectRoutes: ["GET /sso/oidc/callback/:id", "GET /sso/saml/complete/:id"],
    errorPath: SSO_ERROR_PATH,
    ownsEmail: isOwnedBySsoConnection,
    assertSessionAccess: assertSsoAccess,
    assertRequirementPossible: assertSsoRequirementPossible,
    beforeDomainDeleted: async (tx, deps, principal, domain) => {
      if (!(await hasSsoConnection(tx, domain))) {
        return;
      }
      const mayManageSso = principal.role !== null && roleAllows(principal.role, "sso:manage", "write", "live");
      if (!mayManageSso) {
        throw new AppError(
          "forbidden",
          defineMessage("removing a domain of an SSO connection needs sso:manage"),
          {},
          {
            permission: "sso:manage",
          },
        );
      }
      await clearDomainIdentities(tx, deps, actorOf(principal), domain, "domain_deleted");
    },
  },
];

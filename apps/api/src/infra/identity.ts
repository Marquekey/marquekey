import type { BetterAuthPlugin } from "better-auth";
import type { BaseDeps, Deps, Principal, Session, Tx } from "./context.ts";
import { memoizedDiscovery } from "./discovery.ts";

export type AccessDeps = Pick<Deps, "db" | "secrets" | "now" | "log" | "marquekeyPublicKeys">;

export type AccessSession = Pick<Session, "authMethod" | "ssoConnectionId"> & { user: Pick<Session["user"], "email"> };

export interface IdentityExtension {
  id: string;
  endpoints: (deps: Deps) => NonNullable<BetterAuthPlugin["endpoints"]>;
  redirectRoutes: readonly string[];
  errorPath: string;
  ownsEmail: (db: BaseDeps["db"], email: string) => Promise<boolean>;
  assertSessionAccess: (
    deps: AccessDeps,
    session: AccessSession,
    access: { vendorId: string; role: Principal["role"]; ssoRequired?: boolean },
  ) => Promise<void>;
  assertRequirementPossible: (tx: Tx, vendorId: string) => Promise<void>;
  beforeDomainDeleted: (
    tx: Tx,
    deps: Pick<BaseDeps, "now">,
    principal: Principal,
    domain: { id: string; hostname: string; vendorId: string },
  ) => Promise<void>;
}

function isExtensions(value: unknown): value is readonly IdentityExtension[] {
  return Array.isArray(value) && value.every((item) => typeof item === "object" && item !== null && "id" in item);
}

export const identityExtensions = memoizedDiscovery(
  ".identity.ts",
  "identityExtensions",
  isExtensions,
  (item) => item.id,
);

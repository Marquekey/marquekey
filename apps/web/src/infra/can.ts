import { isEnvironmentMode } from "@marquekey/platform/modes";
import { type Access, levelAllows, type Permission, type Role, roleAllows } from "@marquekey/platform/roles";
import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { type OperationRule, permissionsQuery } from "../permissions/permissions.queries.ts";
import { useMode } from "./mode.ts";
import { useProductScope } from "./product-scope.ts";
import { type ProductGrant, useCurrentVendor, useMe } from "./session.ts";

export type Reach = "mode" | "live";

export interface Subject {
  role: Role;
  grants: readonly ProductGrant[];
  isReseller: boolean;
}

const NO_GRANTS: readonly ProductGrant[] = [];

export function subjectOf(vendor: { role: Role; grants?: readonly ProductGrant[]; resellerId: string | null } | null) {
  return {
    role: vendor?.role ?? "none",
    grants: vendor?.grants ?? NO_GRANTS,
    isReseller: vendor?.resellerId != null,
  } satisfies Subject;
}

export function hasAccess(subject: Subject): boolean {
  return subject.role !== "none" || subject.grants.length > 0;
}

function grantAllows(grant: ProductGrant, permission: Permission, access: Access, mode: Mode): boolean | null {
  const level = grant.levels[permission];
  return level === undefined ? null : levelAllows(level, access, mode);
}

export function canDo(
  subject: Subject | Role,
  mode: Mode,
  permission: Permission,
  access: Access = "write",
  reach: Reach = "mode",
  productId: string | null = null,
): boolean {
  const { role, grants } = typeof subject === "string" ? subjectOf({ role: subject, resellerId: null }) : subject;
  const target = access === "write" && reach === "live" ? "live" : mode;
  const vendorAllows = roleAllows(role, permission, access, target);
  if (productId !== null) {
    const grant = grants.find((candidate) => candidate.productId === productId);
    return (grant && grantAllows(grant, permission, access, target)) ?? vendorAllows;
  }
  return vendorAllows || grants.some((grant) => grantAllows(grant, permission, access, target) === true);
}

export function useSubject(): Subject {
  return subjectOf(useCurrentVendor());
}

export function useOwnership(): (resellerId: string | null) => boolean {
  const viewerResellerId = useCurrentVendor()?.resellerId ?? null;
  return (resellerId) => resellerId === null || resellerId === viewerResellerId;
}

export function useOwnsRecord(resellerId: string | null): boolean {
  return useOwnership()(resellerId);
}

export function useCanOn(): (
  permission: Permission,
  productId: string | null,
  access?: Access,
  reach?: Reach,
) => boolean {
  const subject = useSubject();
  const [mode] = useMode();
  const hasSecondFactor = useLiveGate();
  const isLockedEnvironment = useEnvironmentWritesLocked();
  return (permission, productId, access = "write", reach = "mode") =>
    !(access === "write" && reach === "mode" && isLockedEnvironment) &&
    !(access === "write" && reach === "live" && !hasSecondFactor) &&
    canDo(subject, mode, permission, access, reach, productId);
}

function useEnvironmentWritesLocked(): boolean {
  const [mode] = useMode();
  const isLocked = useQuery({
    ...capabilitiesQuery,
    enabled: isEnvironmentMode(mode),
    select: (data) => data.items.find((item) => item.capability === "products.environments")?.status === "locked",
  }).data;
  return isEnvironmentMode(mode) && isLocked === true;
}

function useLiveGate(): boolean {
  return useMe().session.secondFactorAt !== null;
}

export function useCanAsVendor(permission: Permission, access: Access = "write", reach: Reach = "mode"): boolean {
  const subject = useSubject();
  return useCanWith({ ...subject, grants: NO_GRANTS }, permission, access, reach, null);
}

export function useCan(
  permission: Permission,
  access: Access = "write",
  reach: Reach = "mode",
  productId?: string | null,
): boolean {
  return useCanWith(useSubject(), permission, access, reach, productId);
}

function useCanWith(
  subject: Subject,
  permission: Permission,
  access: Access,
  reach: Reach,
  productId: string | null | undefined,
): boolean {
  const [mode] = useMode();
  const scope = useProductScope();
  const hasSecondFactor = useLiveGate();
  const isLockedEnvironment = useEnvironmentWritesLocked();
  if (access === "write" && (reach === "mode" ? isLockedEnvironment : !hasSecondFactor)) {
    return false;
  }
  return canDo(subject, mode, permission, access, reach, productId === undefined ? scope : productId);
}

export function ruleAllows(
  rule: OperationRule | undefined,
  subject: Subject,
  mode: Mode,
  hasSecondFactor: boolean,
  productId: string | null,
  isIssuersEnabled = true,
): boolean {
  if (!rule || (subject.isReseller && rule.reseller === "no")) {
    return false;
  }
  if (subject.isReseller && rule.reseller === "licensed" && rule.access === "write" && !isIssuersEnabled) {
    return false;
  }
  const permission = (subject.isReseller && rule.resellerPermission) || rule.permission;
  if (permission === null) {
    return false;
  }
  const reach: Reach = rule.access === "write" && rule.writes !== "mode" ? "live" : "mode";
  if (reach === "live" && !hasSecondFactor) {
    return false;
  }
  return canDo(subject, mode, permission as Permission, rule.access, reach, productId);
}

export function useOperationRules(): ReadonlyMap<string, OperationRule> {
  const operations = useQuery(permissionsQuery).data?.operations;
  return useMemo(() => new Map(operations?.map((rule) => [rule.operationId, rule])), [operations]);
}

export function useAllows(operationId: string, productId?: string | null): boolean {
  const rules = useOperationRules();
  const capabilities = useQuery(capabilitiesQuery).data;
  const isIssuersEnabled =
    capabilities?.items.find((item) => item.capability === "resellers.issuers")?.status !== "locked";
  const subject = useSubject();
  const [mode] = useMode();
  const scope = useProductScope();
  const hasSecondFactor = useLiveGate();
  const isLockedEnvironment = useEnvironmentWritesLocked();
  const rule = rules.get(operationId);
  if (isLockedEnvironment && rule?.access === "write" && rule.writes === "mode") {
    return false;
  }
  return ruleAllows(
    rule,
    subject,
    mode,
    hasSecondFactor,
    productId === undefined ? scope : productId,
    isIssuersEnabled,
  );
}

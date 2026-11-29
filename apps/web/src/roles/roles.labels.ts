import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Role } from "../infra/session.ts";

const LABELS: Record<Role, MessageDescriptor> = {
  owner: msg`Owner`,
  admin: msg`Admin`,
  developer: msg`Developer`,
  sales: msg`Sales`,
  support: msg`Support`,
  viewer: msg`Viewer`,
  none: msg`No access`,
};

const DESCRIPTIONS: Record<Role, MessageDescriptor> = {
  owner: msg`Everything, including roots, issuers, going live and other owners.`,
  admin: msg`Everything except roots and issuers; manages users who are not owners.`,
  developer: msg`Full access in test mode and read access in live.`,
  sales: msg`Customers, contacts and licenses.`,
  support: msg`Reads licenses and operates keys and activations.`,
  viewer: msg`Reads plans, customers, licenses and events.`,
  none: msg`No access to the vendor; only grants per product.`,
};

export const ASSIGNABLE_ROLES: readonly Role[] = ["owner", "admin", "developer", "sales", "support", "viewer", "none"];

export function roleLabel(role: Role): MessageDescriptor {
  return LABELS[role];
}

export function roleDescription(role: Role): MessageDescriptor {
  return DESCRIPTIONS[role];
}

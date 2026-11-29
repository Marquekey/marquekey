import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Role } from "../infra/session.ts";
import { roleLabel } from "../roles/roles.labels.ts";

export const VENDOR_STATUS_LABELS: Record<string, MessageDescriptor> = {
  active: msg`Active`,
  read_only: msg`Read-only`,
  restricted: msg`Restricted`,
  suspended: msg`Suspended`,
  moving: msg`Moving to self-hosted`,
  deleting: msg`Being deleted`,
  deleted: msg`Deleted`,
};

export const SUBSCRIPTION_STATUS_LABELS: Record<string, MessageDescriptor> = {
  incomplete: msg`Incomplete`,
  incomplete_expired: msg`Expired before paying`,
  trialing: msg`In trial`,
  active: msg`Active`,
  past_due: msg`Payment overdue`,
  unpaid: msg`Unpaid`,
  canceled: msg`Canceled`,
  paused: msg`Paused`,
};

export const KEY_STATUS_LABELS: Record<string, MessageDescriptor> = {
  active: msg`active`,
  retiring: msg`retiring`,
  lost: msg`lost`,
  destroyed: msg`destroyed`,
};

export const COST_COMPONENT_LABELS: Record<string, MessageDescriptor> = {
  postgres: msg`Postgres`,
  compute: msg`Compute`,
  egress: msg`Egress`,
  email: msg`Email`,
  stripe_fees: msg`Stripe fees`,
  tls: msg`Certificates`,
  other: msg`Other`,
};

export function labelOf(labels: Record<string, MessageDescriptor>, value: string): MessageDescriptor {
  return labels[value] ?? { id: value, message: value };
}

export function memberRoleLabel(role: string): MessageDescriptor {
  return roleLabel(role as Role);
}

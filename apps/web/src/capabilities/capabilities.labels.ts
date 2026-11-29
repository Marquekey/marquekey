import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Capability } from "./capabilities.queries.ts";

export const CAPABILITY_LABELS: Record<Capability, MessageDescriptor> = {
  "instance.ha": msg`High availability with failover`,
  "products.environments": msg`Extra environments`,
  "licenses.floating": msg`Floating licenses`,
  "activations.airgapped": msg`Air-gapped activations at scale`,
  "trust.rotation": msg`Several active roots and rotation`,
  "trust.kms": msg`Root custody in KMS or HSM`,
  "brands.multiple": msg`Several brands`,
  "resellers.issuers": msg`Resellers with their own issuer`,
  "resellers.brands": msg`Signed distribution brand`,
  "resellers.reports": msg`Signed issuance reports`,
  "reports.advanced": msg`Advanced reports and export`,
  "events.siem": msg`Event export to a SIEM`,
  "audit.advanced": msg`Advanced audit`,
  "auth.sso": msg`SSO and SCIM`,
  "auth.productRoles": msg`Permissions per product`,
  "usage.metering": msg`Usage billing`,
  "data.portability": msg`Data portability`,
  "billing.stripePanel": msg`Billing panel`,
  "store.providers": msg`More payment providers`,
  "distribution.artifacts": msg`Downloads gated by license`,
};

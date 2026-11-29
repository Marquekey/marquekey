import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { pagedQuery } from "../../infra/paged.ts";
import type { GrantRole } from "../roles/roles.queries.ts";

export type ScimTokenStatus = "active" | "expired" | "revoked" | "creator_not_owner";

export interface ScimToken {
  id: string;
  prefix: string;
  connection: { id: string; name: string };
  createdBy: { id: string; email: string };
  status: ScimTokenStatus;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface ScimTokens {
  baseUrl: string;
  items: ScimToken[];
}

export interface CreatedScimToken {
  token: string;
  baseUrl: string;
  scimToken: ScimToken;
}

export interface ScimMapping {
  id: string;
  scimGroupId: string;
  role: GrantRole | null;
  customRoleId: string | null;
  customRoleName: string | null;
  productIds: string[] | null;
  createdAt: string;
}

export interface ScimGroup {
  id: string;
  displayName: string;
  externalId: string | null;
  connection: { id: string; name: string };
  memberCount: number;
  mappings: ScimMapping[];
  createdAt: string;
}

export const SCIM_KEY = ["scim"] as const;

export const scimGroupsQuery = pagedQuery<ScimGroup>([...SCIM_KEY, "groups"], "/v1/scim/groups");

export const TOKEN_STATUS_LABELS: Record<ScimTokenStatus, MessageDescriptor> = {
  active: msg`Active`,
  expired: msg`Expired`,
  revoked: msg`Revoked`,
  creator_not_owner: msg`Stopped: its creator is no longer an owner`,
};

export const TOKEN_STATUS_TONES = {
  active: "success",
  expired: "warning",
  revoked: "neutral",
  creator_not_owner: "destructive",
} as const;

export const EXPIRATIONS: { value: string; label: MessageDescriptor }[] = [
  { value: "never", label: msg`Never` },
  { value: "30", label: msg`30 days` },
  { value: "90", label: msg`90 days` },
  { value: "365", label: msg`365 days` },
];

import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import type { WithReauth } from "../infra/reauth.tsx";
import type { Role } from "../infra/session.ts";

export interface Invitation {
  id: string;
  email: string;
  role: Role;
  status: string;
  expiresAt: string;
}

export const INVITATIONS_KEY = ["invitations"] as const;

export const invitationsQuery = pagedQuery<Invitation>(INVITATIONS_KEY, "/v1/invitations");

export function inviteUser(withReauth: WithReauth, input: { email: string; role: Role }): Promise<unknown> {
  return withReauth(() => api("POST", "/v1/invitations", input));
}

import { expect } from "bun:test";
import { CLIENT_IP_HEADER } from "../../../infra/client-ip.ts";
import type { Harness } from "../../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../../license/license.test-lab.ts";
import { createSsoLab, nextIp, type SsoWorld, worldOver } from "../../sso/test/sso.test-lab.ts";

export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

export interface ScimUserView {
  id: string;
  externalId?: string;
  userName: string;
  name: { formatted: string };
  displayName: string;
  active: boolean;
  meta: { location: string; resourceType: string };
}

export interface ScimGroupView {
  id: string;
  externalId?: string;
  displayName: string;
  members?: { value: string; display: string }[];
  meta: { location: string };
}

export interface ScimErrorView {
  schemas: string[];
  status: string;
  scimType?: string;
  detail: string;
}

export interface ScimListView<T> {
  totalResults: number;
  startIndex: number;
  itemsPerPage: number;
  Resources: T[];
}

export interface ScimResponse<T> {
  status: number;
  body: T;
  headers: Headers;
}

export async function scimRequest<T = unknown>(
  world: SsoWorld,
  token: string | null,
  method: string,
  path: string,
  options: { body?: unknown; contentType?: string } = {},
): Promise<ScimResponse<T>> {
  const headers = new Headers({ [CLIENT_IP_HEADER]: nextIp() });
  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }
  if (options.body !== undefined) {
    headers.set("content-type", options.contentType ?? "application/scim+json");
  }
  const response = await world.app.request(`http://localhost/scim/v2${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T, headers: response.headers };
}

export async function createScimLab(harness: Harness, world: SsoWorld, options: { slug: string }) {
  const lab = await createSsoLab(harness, world, { slug: options.slug });
  const { client, connection } = await lab.activeConnection();

  async function createToken(connectionId = connection.id, expiresInDays: number | null = null) {
    const response = await client.request<{ token: string; scimToken: { id: string; prefix: string } }>(
      "POST",
      "/v1/scim/tokens",
      { body: { ssoConnectionId: connectionId, expiresInDays } },
    );
    expect(response.status, response.text).toBe(201);
    return { token: response.body.token, id: response.body.scimToken.id };
  }

  const created = await createToken();

  function scim<T = unknown>(method: string, path: string, scimOptions: { body?: unknown } = {}) {
    return scimRequest<T>(world, created.token, method, path, scimOptions);
  }

  async function provision(email: string, extra: Record<string, unknown> = {}) {
    const response = await scim<ScimUserView>("POST", "/Users", {
      body: { schemas: [USER_SCHEMA], userName: email, ...extra },
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  }

  function patch(id: string, operations: Record<string, unknown>[]) {
    return scim<ScimUserView & ScimErrorView>("PATCH", `/Users/${id}`, {
      body: { schemas: [PATCH_SCHEMA], Operations: operations },
    });
  }

  async function group(displayName: string, members: string[] = [], extra: Record<string, unknown> = {}) {
    const response = await scim<ScimGroupView>("POST", "/Groups", {
      body: { schemas: [GROUP_SCHEMA], displayName, members: members.map((value) => ({ value })), ...extra },
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  }

  function patchGroup(id: string, operations: Record<string, unknown>[]) {
    return scim<ScimGroupView & ScimErrorView>("PATCH", `/Groups/${id}`, {
      body: { schemas: [PATCH_SCHEMA], Operations: operations },
    });
  }

  return {
    ...lab,
    world,
    client,
    connection,
    token: created.token,
    tokenId: created.id,
    createToken,
    scim,
    provision,
    patch,
    group,
    patchGroup,
  };
}

export type ScimLab = Awaited<ReturnType<typeof createScimLab>>;

export async function lockedWorld(harness: Harness, world: SsoWorld) {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  return {
    issuer,
    world: worldOver(harness, world.deps.outbound, world.routes, { marquekeyPublicKeys: [issuer.publicKey] }),
  };
}

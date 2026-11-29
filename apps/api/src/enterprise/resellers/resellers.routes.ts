import { z } from "@hono/zod-openapi";
import { productPackageV1Schema } from "@marquekey/contracts/public";
import { currentPrincipal, requireCookieSession, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../../infra/http.ts";
import { buildProductPackage } from "../../products/products.package.ts";
import { createResellerIssuer, installResellerIssuerCertificate, revokeResellerIssuer } from "./resellers.issuers.ts";
import {
  addResellerMember,
  inviteResellerMember,
  listInvitationsOfReseller,
  listResellerMembers,
  removeResellerMember,
  revokeInvitationOfReseller,
} from "./resellers.members.ts";
import { changeResellerPlan, createReseller } from "./resellers.plans.ts";
import {
  Reseller,
  ResellerCertificate,
  ResellerCertificateInput,
  ResellerCreate,
  ResellerCreated,
  ResellerExchangeToken,
  ResellerInvitation,
  ResellerInvitationParams,
  ResellerIssuer,
  ResellerIssuerChange,
  ResellerKidParams,
  ResellerMember,
  ResellerMemberInput,
  ResellerMemberParams,
  ResellerPatch,
  ResellerPlanChange,
  ResellerRequestInput,
  ResellerRevoked,
} from "./resellers.schemas.ts";
import { getResellerCertificate, regenerateExchangeToken, uploadResellerRequest } from "./resellers.server.ts";
import { getReseller, listResellers, transitionReseller, updateReseller } from "./resellers.service.ts";

const list = defineRoute({
  method: "get",
  path: "/v1/resellers",
  operationId: "resellers.list",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(Reseller)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/resellers",
  operationId: "resellers.create",
  policy: requireCredential,
  capability: "resellers.issuers",
  secrets: ["exchangeToken"],
  request: { ...body(ResellerCreate) },
  responses: { 201: json(ResellerCreated), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}",
  operationId: "resellers.get",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Reseller), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/resellers/{id}",
  operationId: "resellers.update",
  policy: requireCredential,
  capability: "resellers.issuers",
  request: { params: IdParam, ...body(ResellerPatch) },
  responses: { 200: json(Reseller), ...problemResponses },
});

const suspend = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/suspend",
  operationId: "resellers.suspend",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Reseller), ...problemResponses },
});

const resume = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/resume",
  operationId: "resellers.resume",
  policy: requireCredential,
  capability: "resellers.issuers",
  request: { params: IdParam },
  responses: { 200: json(Reseller), ...problemResponses },
});

const end = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/end",
  operationId: "resellers.end",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Reseller), ...problemResponses },
});

const createIssuer = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/issuers",
  operationId: "resellers.createIssuer",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  request: { params: IdParam },
  responses: { 200: json(ResellerIssuerChange), ...problemResponses },
});

const createKmsIssuer = defineRoute({
  method: "post",
  path: "/v1/kms-keys/{id}/reseller-issuer",
  operationId: "kmsKeys.createResellerIssuer",
  summary: "Create the issuer of a tenant reseller on this key",
  policy: requireCookieSession,
  capability: "trust.kms",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ resellerId: idSchema() })
        .openapi("KmsResellerIssuer", { example: { resellerId: "rsl_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" } }),
    ),
  },
  responses: { 200: json(ResellerIssuerChange), ...problemResponses },
});

const installCertificate = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/issuers/{kid}/certificate",
  operationId: "resellers.installCertificate",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: ResellerKidParams, ...body(ResellerCertificateInput) },
  responses: { 200: json(ResellerIssuer), ...problemResponses },
});

const revokeIssuer = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/issuers/{kid}/revoke",
  operationId: "resellers.revokeIssuer",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: ResellerKidParams },
  responses: { 200: json(ResellerRevoked), ...problemResponses },
});

const uploadRequest = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/csr",
  operationId: "resellers.uploadRequest",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam, ...body(ResellerRequestInput) },
  responses: { 200: json(ResellerIssuerChange), ...problemResponses },
});

const certificate = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}/certificate",
  operationId: "resellers.certificate",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(ResellerCertificate), ...problemResponses },
});

const regenerateToken = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/exchange-token",
  operationId: "resellers.regenerateExchangeToken",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  secrets: ["exchangeToken"],
  request: { params: IdParam },
  responses: { 200: json(ResellerExchangeToken), ...problemResponses },
});

const productPackage = defineRoute({
  method: "get",
  path: "/v1/products/{id}/package",
  operationId: "resellers.package",
  policy: requireCredential,
  capability: "resellers.issuers",
  request: { params: IdParam },
  responses: { 200: json(productPackageV1Schema), ...problemResponses },
});

const listMembers = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}/members",
  operationId: "resellers.listMembers",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(page(ResellerMember)), ...problemResponses },
});

const addMember = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/members",
  operationId: "resellers.addMember",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  request: { params: IdParam, ...body(ResellerMemberInput) },
  responses: { 201: json(ResellerMember), ...problemResponses },
});

const removeMember = defineRoute({
  method: "delete",
  path: "/v1/resellers/{id}/members/{userId}",
  operationId: "resellers.removeMember",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: ResellerMemberParams },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const changePlan = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/plan",
  operationId: "resellers.changePlan",
  policy: requireCredential,
  capability: "resellers.issuers",
  request: { params: IdParam, ...body(ResellerPlanChange) },
  responses: { 200: json(Reseller), ...problemResponses },
});

const listInvitations = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}/invitations",
  operationId: "resellers.listInvitations",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(page(ResellerInvitation)), ...problemResponses },
});

const invite = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/invitations",
  operationId: "resellers.invite",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  request: { params: IdParam, ...body(ResellerMemberInput) },
  responses: { 201: json(ResellerInvitation), ...problemResponses },
});

const revokeInvitation = defineRoute({
  method: "delete",
  path: "/v1/resellers/{id}/invitations/{invitationId}",
  operationId: "resellers.revokeInvitation",
  policy: requireCookieSession,
  capability: "resellers.issuers",
  whenLocked: "open",
  request: { params: ResellerInvitationParams },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listResellers(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createReseller(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(get, async (c) =>
    c.json(await getReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(await updateReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(suspend, async (c) =>
    c.json(await transitionReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id, "suspend"), 200),
  );
  app.openapi(resume, async (c) =>
    c.json(await transitionReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id, "resume"), 200),
  );
  app.openapi(end, async (c) =>
    c.json(await transitionReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id, "end"), 200),
  );
  app.openapi(createKmsIssuer, async (c) =>
    c.json(
      await createResellerIssuer(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("json").resellerId,
        c.req.valid("param").id,
      ),
      200,
    ),
  );
  app.openapi(createIssuer, async (c) =>
    c.json(await createResellerIssuer(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(installCertificate, async (c) => {
    const { id, kid } = c.req.valid("param");
    return c.json(
      await installResellerIssuerCertificate(c.var.deps, currentPrincipal(c), id, kid, c.req.valid("json").certificate),
      200,
    );
  });
  app.openapi(revokeIssuer, async (c) => {
    const { id, kid } = c.req.valid("param");
    return c.json(await revokeResellerIssuer(c.var.deps, currentPrincipal(c), id, kid), 200);
  });
  app.openapi(uploadRequest, async (c) =>
    c.json(
      await uploadResellerRequest(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("json").request,
      ),
      200,
    ),
  );
  app.openapi(certificate, async (c) =>
    c.json(await getResellerCertificate(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(regenerateToken, async (c) =>
    c.json(await regenerateExchangeToken(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(productPackage, async (c) =>
    c.json(await buildProductPackage(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(listMembers, async (c) =>
    c.json(await listResellerMembers(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(addMember, async (c) =>
    c.json(await addResellerMember(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(removeMember, async (c) => {
    const { id, userId } = c.req.valid("param");
    return c.json(await removeResellerMember(c.var.deps, currentPrincipal(c), id, userId), 200);
  });
  app.openapi(changePlan, async (c) =>
    c.json(
      await changeResellerPlan(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(listInvitations, async (c) =>
    c.json(await listInvitationsOfReseller(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(invite, async (c) =>
    c.json(
      await inviteResellerMember(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      201,
    ),
  );
  app.openapi(revokeInvitation, async (c) => {
    const { id, invitationId } = c.req.valid("param");
    return c.json(await revokeInvitationOfReseller(c.var.deps, currentPrincipal(c), id, invitationId), 200);
  });
}

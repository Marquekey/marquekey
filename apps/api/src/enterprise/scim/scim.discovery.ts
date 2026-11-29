import { SCIM_GROUP_SCHEMA, SCIM_LIST_SCHEMA, SCIM_MAX_PAGE, SCIM_USER_SCHEMA } from "./scim.schemas.ts";
import { scimBaseUrl } from "./scim.service.ts";

const RESOURCE_TYPE_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:ResourceType";
const SCHEMA_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Schema";

function listOf(resources: object[]) {
  return {
    schemas: [SCIM_LIST_SCHEMA],
    totalResults: resources.length,
    startIndex: 1,
    itemsPerPage: resources.length,
    Resources: resources,
  };
}

function attribute(
  name: string,
  type: "string" | "boolean" | "complex" | "reference",
  options: {
    required?: boolean;
    multiValued?: boolean;
    mutability?: "readOnly" | "readWrite" | "immutable";
    uniqueness?: "none" | "server";
    caseExact?: boolean;
    subAttributes?: object[];
    referenceTypes?: string[];
  } = {},
) {
  return {
    name,
    type,
    multiValued: options.multiValued ?? false,
    required: options.required ?? false,
    caseExact: options.caseExact ?? false,
    mutability: options.mutability ?? "readWrite",
    returned: "default",
    uniqueness: options.uniqueness ?? "none",
    ...(options.subAttributes ? { subAttributes: options.subAttributes } : {}),
    ...(options.referenceTypes ? { referenceTypes: options.referenceTypes } : {}),
  };
}

export function scimServiceProviderConfig(publicUrl: string) {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: SCIM_MAX_PAGE },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "Bearer token",
        description: "A SCIM token of the vendor, sent as Authorization: Bearer mk_scim_...",
        primary: true,
      },
    ],
    meta: {
      resourceType: "ServiceProviderConfig",
      location: `${scimBaseUrl(publicUrl)}/ServiceProviderConfig`,
    },
  };
}

export function scimResourceTypes(publicUrl: string) {
  return listOf([
    {
      schemas: [RESOURCE_TYPE_SCHEMA],
      id: "User",
      name: "User",
      endpoint: "/Users",
      description: "A member of the vendor of the token",
      schema: SCIM_USER_SCHEMA,
      meta: { resourceType: "ResourceType", location: `${scimBaseUrl(publicUrl)}/ResourceTypes/User` },
    },
    {
      schemas: [RESOURCE_TYPE_SCHEMA],
      id: "Group",
      name: "Group",
      endpoint: "/Groups",
      description: "A group of the vendor of the token, created by its SSO connection",
      schema: SCIM_GROUP_SCHEMA,
      meta: { resourceType: "ResourceType", location: `${scimBaseUrl(publicUrl)}/ResourceTypes/Group` },
    },
  ]);
}

export function scimSchemas(publicUrl: string) {
  return listOf([
    {
      schemas: [SCHEMA_SCHEMA],
      id: SCIM_USER_SCHEMA,
      name: "User",
      description: "A member of the vendor of the token; userName is the email",
      attributes: [
        attribute("userName", "string", { required: true, uniqueness: "server" }),
        attribute("name", "complex", {
          subAttributes: [
            attribute("formatted", "string"),
            attribute("givenName", "string"),
            attribute("familyName", "string"),
          ],
        }),
        attribute("displayName", "string"),
        attribute("emails", "complex", {
          multiValued: true,
          mutability: "readOnly",
          subAttributes: [
            attribute("value", "string", { mutability: "readOnly" }),
            attribute("type", "string", { mutability: "readOnly" }),
            attribute("primary", "boolean", { mutability: "readOnly" }),
          ],
        }),
        attribute("active", "boolean"),
        attribute("externalId", "string", { caseExact: true }),
      ],
      meta: { resourceType: "Schema", location: `${scimBaseUrl(publicUrl)}/Schemas/${SCIM_USER_SCHEMA}` },
    },
    {
      schemas: [SCHEMA_SCHEMA],
      id: SCIM_GROUP_SCHEMA,
      name: "Group",
      description: "A group of the vendor of the token; members are the ids of its users",
      attributes: [
        attribute("displayName", "string", { required: true, uniqueness: "server" }),
        attribute("members", "complex", {
          multiValued: true,
          subAttributes: [
            attribute("value", "string", { mutability: "immutable" }),
            attribute("display", "string", { mutability: "readOnly" }),
            attribute("$ref", "reference", { mutability: "immutable", referenceTypes: ["User"] }),
          ],
        }),
        attribute("externalId", "string", { caseExact: true }),
      ],
      meta: { resourceType: "Schema", location: `${scimBaseUrl(publicUrl)}/Schemas/${SCIM_GROUP_SCHEMA}` },
    },
  ]);
}

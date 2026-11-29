import { hashLicenseKey } from "@marquekey/platform/secrets";
import { isCatalogKey } from "../catalog/catalog.keys.ts";
import type { Deps } from "../infra/context.ts";
import { SLUG } from "../infra/product-slug.ts";
import type { ImportBlocker } from "./cloud-data.import.report.ts";
import { type Draft, rowIssue, type Snapshot, type SnapshotLicense } from "./cloud-data.import.snapshot.ts";

export const KEYGEN_DEFAULT_URL = "https://api.keygen.sh";
const PAGE_SIZE = 100;
const MAX_REMOTE_ROWS = 200_000;
const NAME_MAX = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESOURCES = ["products", "policies", "entitlements", "licenses", "users"] as const;

type Resource = {
  id: string;
  attributes: Record<string, unknown>;
  relationships: Record<string, unknown>;
};

export interface KeygenData {
  products: Resource[];
  policies: Resource[];
  entitlements: Resource[];
  licenses: Resource[];
  users: Resource[];
  policyEntitlements: Record<string, string[]>;
}

export interface KeygenConnection {
  url: string;
  account: string;
  token: string;
}

class Unreachable extends Error {
  readonly blocker: ImportBlocker;

  constructor(blocker: ImportBlocker) {
    super(blocker.code);
    this.blocker = blocker;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function resourceOf(value: unknown): Resource | null {
  const item = asRecord(value);
  return typeof item.id === "string" && item.id !== ""
    ? { id: item.id, attributes: asRecord(item.attributes), relationships: asRecord(item.relationships) }
    : null;
}

function resourcesOf(value: unknown): Resource[] | null {
  const items = Array.isArray(value) ? value : asRecord(value).data;
  if (!Array.isArray(items)) {
    return null;
  }
  const out = items.map(resourceOf);
  return out.every((item): item is Resource => item !== null) ? out : null;
}

export function readKeygenFile(text: string): KeygenData | ImportBlocker {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { code: "file_invalid", detail: "not_json" };
  }
  const root = asRecord(parsed);
  const data: KeygenData = {
    products: [],
    policies: [],
    entitlements: [],
    licenses: [],
    users: [],
    policyEntitlements: {},
  };
  for (const name of RESOURCES) {
    if (root[name] === undefined) {
      continue;
    }
    const found = resourcesOf(root[name]);
    if (!found) {
      return { code: "file_invalid", detail: "bad_resource", field: name };
    }
    data[name] = found;
  }
  for (const [policy, value] of Object.entries(asRecord(root.policyEntitlements))) {
    const found =
      Array.isArray(value) && value.every((item) => typeof item === "string")
        ? value
        : resourcesOf(value)?.map((item) => item.id);
    if (!found) {
      return { code: "file_invalid", detail: "bad_resource", field: "policyEntitlements" };
    }
    data.policyEntitlements[policy] = found;
  }
  const total = RESOURCES.reduce((sum, name) => sum + data[name].length, 0);
  if (total === 0) {
    return { code: "file_invalid", detail: "no_rows" };
  }
  return data;
}

function baseOf(connection: KeygenConnection): string {
  const url = new URL(connection.url);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}/v1/accounts/${encodeURIComponent(connection.account)}`;
}

async function pagesOf(deps: Deps, connection: KeygenConnection, path: string, budget: { left: number }) {
  const out: Resource[] = [];
  for (let page = 1; ; page += 1) {
    let response: Response;
    try {
      response = await deps.outbound.fetch(
        `${baseOf(connection)}/${path}${path.includes("?") ? "&" : "?"}page[size]=${PAGE_SIZE}&page[number]=${page}`,
        {
          headers: {
            authorization: `Bearer ${connection.token}`,
            accept: "application/vnd.api+json",
          },
          redirect: "error",
        },
      );
    } catch {
      throw new Unreachable({ code: "keygen_unreachable" });
    }
    if (response.status === 401 || response.status === 403) {
      throw new Unreachable({ code: "keygen_unauthorized" });
    }
    if (!response.ok) {
      throw new Unreachable({ code: "keygen_unreachable" });
    }
    const body = (await response.json().catch(() => null)) as unknown;
    const found = resourcesOf(body);
    if (!found) {
      throw new Unreachable({ code: "keygen_unreachable", detail: "bad_response" });
    }
    budget.left -= found.length;
    if (budget.left < 0) {
      throw new Unreachable({ code: "too_many_rows", rows: MAX_REMOTE_ROWS });
    }
    out.push(...found);
    if (found.length < PAGE_SIZE) {
      return out;
    }
  }
}

export async function fetchKeygen(deps: Deps, connection: KeygenConnection): Promise<KeygenData | ImportBlocker> {
  const budget = { left: MAX_REMOTE_ROWS };
  try {
    const data: KeygenData = {
      products: await pagesOf(deps, connection, "products", budget),
      policies: await pagesOf(deps, connection, "policies", budget),
      entitlements: await pagesOf(deps, connection, "entitlements", budget),
      licenses: await pagesOf(deps, connection, "licenses", budget),
      users: await pagesOf(deps, connection, "users", budget),
      policyEntitlements: {},
    };
    for (const policy of data.policies) {
      data.policyEntitlements[policy.id] = (
        await pagesOf(deps, connection, `policies/${encodeURIComponent(policy.id)}/entitlements`, budget)
      ).map((item) => item.id);
    }
    return data;
  } catch (error) {
    if (error instanceof Unreachable) {
      return error.blocker;
    }
    throw error;
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

function featureKeyOf(code: string): string {
  return code
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^[^a-z]+/, "");
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function idOf(resource: Resource, name: string): string | null {
  const data = asRecord(resource.relationships[name]).data;
  const id = asRecord(data).id;
  return typeof id === "string" ? id : null;
}

function idsOf(resource: Resource, name: string): string[] {
  const data = asRecord(resource.relationships[name]).data;
  return Array.isArray(data)
    ? data.flatMap((item) => (typeof asRecord(item).id === "string" ? [String(asRecord(item).id)] : []))
    : [];
}

function numberOf(resource: Resource, ...names: string[]): number | null {
  for (const name of names) {
    const value = resource.attributes[name];
    if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
      return value;
    }
  }
  return null;
}

interface State {
  data: KeygenData;
  snapshot: Snapshot;
  issues: ImportBlocker[];
  ceiling: number;
  productRefs: Set<string>;
  featureKeys: Map<string, string>;
  policyProduct: Map<string, string>;
  policySlug: Map<string, string>;
  userKeys: Set<string>;
}

function reject(state: State, table: string, detail: string, ref: string, field: string) {
  state.issues.push(rowIssue(table, detail, { ref, field }));
}

function addProducts(state: State) {
  const slugs = new Set<string>();
  for (const product of state.data.products) {
    const name = text(product.attributes.name) || product.id;
    const slug = slugify(text(product.attributes.code) || name);
    if (!SLUG.safeParse(slug).success || name.length > NAME_MAX) {
      reject(state, "products", "invalid_value", product.id, "name");
    } else if (slugs.has(slug)) {
      reject(state, "products", "duplicate_slug", product.id, "name");
    } else {
      slugs.add(slug);
      state.productRefs.add(product.id);
      state.snapshot.products.push({ ref: product.id, slug, name });
    }
  }
}

function addEntitlements(state: State) {
  for (const entitlement of state.data.entitlements) {
    const key = featureKeyOf(text(entitlement.attributes.code) || text(entitlement.attributes.name));
    if (isCatalogKey(key)) {
      state.featureKeys.set(entitlement.id, key);
    } else {
      reject(state, "features", "invalid_value", entitlement.id, "code");
    }
  }
}

function featuresOfPolicy(state: State, policy: Resource, productRef: string): string[] {
  const ids = new Set([...idsOf(policy, "entitlements"), ...(state.data.policyEntitlements[policy.id] ?? [])]);
  const features = new Set<string>();
  for (const id of ids) {
    const key = state.featureKeys.get(id);
    if (key === undefined) {
      reject(state, "plans", "unknown_entitlement", policy.id, "entitlements");
      continue;
    }
    features.add(key);
    if (!state.snapshot.features.some((feature) => feature.productRef === productRef && feature.key === key)) {
      state.snapshot.features.push({ productRef, key });
    }
  }
  return [...features];
}

function addPolicies(state: State) {
  const taken = new Set<string>();
  for (const policy of state.data.policies) {
    const productRef = idOf(policy, "product");
    if (!productRef || !state.productRefs.has(productRef)) {
      reject(state, "plans", "unknown_product", policy.id, "product");
      continue;
    }
    const name = text(policy.attributes.name) || policy.id;
    const slug = slugify(name);
    if (!SLUG.safeParse(slug).success || name.length > NAME_MAX) {
      reject(state, "plans", "invalid_value", policy.id, "name");
      continue;
    }
    if (taken.has(`${productRef}/${slug}`)) {
      reject(state, "plans", "duplicate_slug", policy.id, "name");
      continue;
    }
    taken.add(`${productRef}/${slug}`);
    const machines = numberOf(policy, "maxMachines", "max_machines");
    if (machines === null) {
      const warnings = state.snapshot.warnings;
      warnings.unlimitedMachines = (warnings.unlimitedMachines ?? 0) + 1;
    }
    state.policyProduct.set(policy.id, productRef);
    state.policySlug.set(policy.id, slug);
    state.snapshot.plans.push({
      productRef,
      slug,
      name,
      maxActivations: machines ?? state.ceiling,
      perpetual: numberOf(policy, "duration") === null,
      features: featuresOfPolicy(state, policy, productRef),
    });
  }
}

function addUsers(state: State) {
  for (const user of state.data.users) {
    const email = text(user.attributes.email);
    const first = text(user.attributes.firstName ?? user.attributes.first_name);
    const last = text(user.attributes.lastName ?? user.attributes.last_name);
    const name = [first, last].filter((part) => part !== "").join(" ") || email || user.id;
    state.userKeys.add(user.id);
    state.snapshot.customers.push({
      key: `user:${user.id}`,
      externalRef: `keygen:user:${user.id}`,
      name: name.slice(0, NAME_MAX),
      contacts: EMAIL.test(email) ? [{ email, name: name === email ? null : name.slice(0, NAME_MAX) }] : [],
    });
  }
}

function statusOf(license: Resource): SnapshotLicense["status"] {
  const state = text(license.attributes.status).toUpperCase();
  if (state === "BANNED") {
    return "revoked";
  }
  return license.attributes.suspended === true || state === "SUSPENDED" ? "suspended" : "active";
}

function customerOf(state: State, license: Resource): string {
  const userId = idOf(license, "user");
  if (userId && state.userKeys.has(userId)) {
    return `user:${userId}`;
  }
  const key = `license:${license.id}`;
  state.snapshot.customers.push({
    key,
    externalRef: `keygen:license:${license.id}`,
    name: (text(license.attributes.name) || `Keygen license ${license.id.slice(0, 8)}`).slice(0, NAME_MAX),
    contacts: [],
  });
  return key;
}

function addLicenses(state: State) {
  const seen = new Set<string>();
  for (const license of state.data.licenses) {
    const policyId = idOf(license, "policy");
    const productRef = policyId ? state.policyProduct.get(policyId) : undefined;
    const planSlug = policyId ? state.policySlug.get(policyId) : undefined;
    const key = text(license.attributes.key);
    const expiry = text(license.attributes.expiry);
    const expiresAt = expiry === "" ? null : new Date(expiry);
    const keyHash = key === "" ? null : hashLicenseKey(key);
    if (!productRef || !planSlug) {
      reject(state, "licenses", "unknown_policy", license.id, "policy");
    } else if (keyHash === null) {
      reject(state, "licenses", "missing_key", license.id, "key");
    } else if (seen.has(keyHash)) {
      reject(state, "licenses", "duplicate_key", license.id, "key");
    } else if (expiresAt !== null && Number.isNaN(expiresAt.getTime())) {
      reject(state, "licenses", "invalid_value", license.id, "expiry");
    } else {
      seen.add(keyHash);
      state.snapshot.licenses.push({
        line: null,
        ref: license.id,
        productRef,
        planSlug,
        customerKey: customerOf(state, license),
        status: statusOf(license),
        expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
        keyHash,
        maxActivations: numberOf(license, "maxMachines", "max_machines"),
        featuresAdd: [],
      });
    }
  }
}

export function keygenDraft(data: KeygenData, input: { ceiling: number }): Draft {
  const state: State = {
    data,
    ceiling: input.ceiling,
    issues: [],
    productRefs: new Set(),
    featureKeys: new Map(),
    policyProduct: new Map(),
    policySlug: new Map(),
    userKeys: new Set(),
    snapshot: {
      v: 1,
      source: "keygen",
      targetProductId: null,
      products: [],
      features: [],
      plans: [],
      customers: [],
      licenses: [],
      warnings: {},
    },
  };
  addProducts(state);
  addEntitlements(state);
  addPolicies(state);
  addUsers(state);
  addLicenses(state);
  return { snapshot: state.snapshot, issues: state.issues };
}

import { expect, test } from "bun:test";
import { rootCertificates, rootKeys, rootSignatures } from "@marquekey/db/root";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { generateKeyPair, issuerRequestFor, newRootKey, readCertificate, rootFileOf } from "@marquekey/root-signing";
import { eq } from "drizzle-orm";
import { type Caller, ORIGIN, rootHarness } from "../../infra/testing.ts";

const harness = rootHarness("root_clients");
const random = seededRandom("root-clients");
const BRAND = { productName: "Partner Cloud", colors: { primary: "#0f766e" } };
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="40" height="40"/></svg>';
const CEILING = { features: ["reports"], limits: { seats: 50 }, mac: 5 };
const TERMS = { days: 365, graceDays: 30, maxDocumentDays: 90 };
const RESELLER_WANT = {
  cap: ["license.issue" as const, "report.sign" as const],
  features: ["*"],
  limits: {},
  mdl: 400 * SECONDS.day,
  mac: 1_000_000_000,
};

interface Client {
  id: string;
  slug: string;
  name: string;
  brandVersion: number;
  archivedAt: string | null;
  brand: Record<string, unknown>;
  assets: Record<string, { sha256: string; contentType: string }>;
  versions: { version: number }[];
  certificates: { id: string; issuerKid: string }[];
}

interface Signed {
  id: string;
  sub: string;
  clientId: string | null;
  certificate: string;
}

type IssuerKey = Awaited<ReturnType<typeof generateKeyPair>>;

let slugs = 0;

async function createClient(owner: Caller, slug = `partner-${++slugs}`) {
  const created = await harness.request<Client>(owner, "POST", "/v1/clients", {
    slug,
    name: `Partner ${slug}`,
    brand: BRAND,
  });
  expect(created.status).toBe(201);
  return created.json;
}

async function imported() {
  const owner = await harness.owner();
  const root = await newRootKey("live");
  const product = fixtureId(random, "prod_");
  const file = await rootFileOf({
    vendor: fixtureId(random, "ven_"),
    product,
    root,
    revocation: null,
    subs: [],
    subKeys: new Map(),
  });
  expect((await harness.request(owner, "POST", "/v1/root-keys", { file })).status).toBe(201);
  return { owner, root, product };
}

type Setup = Awaited<ReturnType<typeof imported>>;

function resellerRequest(
  setup: Setup,
  options: { sub?: string; key?: IssuerKey; want?: Partial<typeof RESELLER_WANT> } = {},
) {
  return (async () =>
    issuerRequestFor({
      key: options.key ?? (await generateKeyPair()),
      product: setup.product,
      mode: "live",
      sub: options.sub ?? fixtureId(random, "rsli_"),
      want: { ...RESELLER_WANT, ...options.want },
      now: numericDate(harness.clock.now),
    }))();
}

async function signFor(setup: Setup, clientId: string, request?: string, extra: Record<string, unknown> = {}) {
  return harness.request<Signed>(setup.owner, "POST", "/v1/certificates", {
    rootKid: setup.root.kid,
    clientId,
    request: request ?? (await resellerRequest(setup)),
    ...TERMS,
    ceiling: CEILING,
    ...extra,
  });
}

async function upload(owner: Caller, clientId: string, slot: string, bytes: Uint8Array<ArrayBuffer> | string) {
  const response = await harness.app.request(`${ORIGIN}/v1/clients/${clientId}/assets/${slot}`, {
    method: "PUT",
    headers: {
      origin: ORIGIN,
      "content-type": "application/octet-stream",
      cookie: [...owner.jar].map(([name, value]) => `${name}=${value}`).join("; "),
    },
    body: typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes,
  });
  return { status: response.status, json: (await response.json()) as Client & { code?: string; detail?: string } };
}

test("a client keeps every version of its brand, and Restore adds a new one with the old content", async () => {
  const owner = await harness.owner();
  const client = await createClient(owner);
  expect(client.brandVersion).toBe(1);

  const logo = await upload(owner, client.id, "logo_light", LOGO);
  expect(logo.status).toBe(200);
  expect(logo.json.brandVersion).toBe(2);
  const input = { slug: client.slug, name: client.name, brand: { ...BRAND, productName: "Partner Next" } };
  const renamed = await harness.request<Client>(owner, "PUT", `/v1/clients/${client.id}`, input);
  expect(renamed.json.brandVersion).toBe(3);
  const same = await harness.request<Client>(owner, "PUT", `/v1/clients/${client.id}`, { ...input, name: "New name" });
  expect(same.json).toMatchObject({ brandVersion: 3, name: "New name" });

  const restored = await harness.request<Client>(owner, "POST", `/v1/clients/${client.id}/brand-versions/2/restore`);
  expect(restored.status).toBe(200);
  expect(restored.json.brandVersion).toBe(4);
  expect(restored.json.brand.productName).toBe("Partner Cloud");
  expect(Object.keys(restored.json.assets)).toEqual(["logo_light"]);
  expect(restored.json.versions.map(({ version }) => version)).toEqual([4, 3, 2, 1]);

  const preview = await harness.app.request(`${ORIGIN}/v1/clients/${client.id}/assets/logo_light`, {
    headers: { cookie: [...owner.jar].map(([name, value]) => `${name}=${value}`).join("; ") },
  });
  expect(preview.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
  expect(await preview.text()).toBe(LOGO);
  const missing = await harness.request(owner, "POST", `/v1/clients/${client.id}/brand-versions/9/restore`);
  expect(missing.status).toBe(404);
});

test("slugs and the shape of a client are validated", async () => {
  const owner = await harness.owner();
  const { slug } = await createClient(owner);
  const taken = await harness.request(owner, "POST", "/v1/clients", { slug, name: "Other", brand: BRAND });
  expect(taken.status).toBe(409);
  expect(taken.json).toMatchObject({ code: "client_slug_taken" });
  for (const invalid of [{ slug: "Acme" }, { slug: "-acme" }, { name: "  " }, { brand: "text" }, { origin: "x" }]) {
    const response = await harness.request(owner, "POST", "/v1/clients", {
      slug: "valid",
      name: "Valid",
      brand: BRAND,
      ...invalid,
    });
    expect(response.status).toBe(400);
  }
});

test("an SVG with a script is refused and a 950 KB font gets the asset error, not the size limit of the API", async () => {
  const owner = await harness.owner();
  const client = await createClient(owner);
  const script = await upload(
    owner,
    client.id,
    "logo_light",
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  expect(script.status).toBe(422);
  expect(script.json.code).toBe("brand_asset_invalid");
  const font = new Uint8Array(950 * 1024);
  font.set(new TextEncoder().encode("wOF2"));
  const large = await upload(owner, client.id, "font", font);
  expect(large.status).toBe(422);
  expect(large.json.code).toBe("brand_asset_invalid");
  expect(large.json.detail).toContain("too_large");
  const huge = await upload(owner, client.id, "font", new Uint8Array(2 * 1024 * 1024));
  expect(huge.status).toBe(413);
  expect(huge.json.code).toBe("payload_too_large");
  const unknownSlot = await upload(owner, client.id, "wallpaper", LOGO);
  expect(unknownSlot.status).toBe(400);
});

test("a client with certificates is not deleted but archived, and then it can't sign or be chosen", async () => {
  const setup = await imported();
  const { owner } = setup;
  const used = await createClient(owner);
  const unused = await createClient(owner);
  expect((await signFor(setup, used.id)).status).toBe(201);

  const refused = await harness.request(owner, "DELETE", `/v1/clients/${used.id}`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "client_in_use" });
  expect((await harness.request(owner, "DELETE", `/v1/clients/${unused.id}`)).status).toBe(204);
  expect((await harness.request(owner, "DELETE", `/v1/clients/${unused.id}`)).status).toBe(404);

  const archived = await harness.request<Client>(owner, "POST", `/v1/clients/${used.id}/archive`);
  expect(archived.json.archivedAt).toBeString();
  const active = await harness.request<Client[]>(owner, "GET", "/v1/clients?archived=false");
  expect(active.json.map(({ id }) => id)).not.toContain(used.id);
  const shelved = await harness.request<Client[]>(owner, "GET", "/v1/clients?archived=true");
  expect(shelved.json.map(({ id }) => id)).toContain(used.id);
  const signing = await signFor(setup, used.id);
  expect(signing.status).toBe(422);
  expect(signing.json).toMatchObject({ code: "invalid_client" });
  expect((await upload(owner, used.id, "logo_light", LOGO)).json.code).toBe("client_archived");

  const back = await harness.request<Client>(owner, "POST", `/v1/clients/${used.id}/unarchive`);
  expect(back.json.archivedAt).toBeNull();
  expect((await signFor(setup, used.id)).status).toBe(201);
  const detail = await harness.request<Client>(owner, "GET", `/v1/clients/${used.id}`);
  expect(detail.json.certificates).toHaveLength(2);
});

test("the certificate keeps its client, takes its name when none is given, and the client can be corrected", async () => {
  const setup = await imported();
  const { owner } = setup;
  const first = await createClient(owner);
  const other = await createClient(owner);
  const key = await generateKeyPair();
  const sub = fixtureId(random, "rsli_");
  const request = await resellerRequest(setup, { key, sub });
  const signed = await signFor(setup, first.id, request);
  expect(signed.json.clientId).toBe(first.id);
  const claims = await readCertificate(signed.json.certificate, {
    product: setup.product,
    publicKey: setup.root.publicKey,
    now: numericDate(harness.clock.now),
  });
  expect(claims.name).toBe(first.name);
  const named = await signFor(setup, first.id, request, { name: "Inside the certificate" });
  const renewed = await readCertificate(named.json.certificate, {
    product: setup.product,
    publicKey: setup.root.publicKey,
    now: numericDate(harness.clock.now),
  });
  expect(renewed.name).toBe("Inside the certificate");

  const taken = await signFor(setup, other.id, request);
  expect(taken.status).toBe(409);
  expect(taken.json).toMatchObject({ code: "issuer_sub_taken" });

  const changed = await harness.request<{ clientId: string }>(
    owner,
    "PUT",
    `/v1/certificates/${signed.json.id}/client`,
    { clientId: other.id },
  );
  expect(changed.json.clientId).toBe(other.id);
  const moved = await harness.request<Client>(owner, "GET", `/v1/clients/${other.id}`);
  expect(moved.json.certificates.map(({ id }) => id).sort()).toEqual([signed.json.id, named.json.id].sort());
  expect((await harness.request<Client>(owner, "GET", `/v1/clients/${first.id}`)).json.certificates).toEqual([]);

  const unknown = await harness.request(owner, "PUT", `/v1/certificates/${signed.json.id}/client`, {
    clientId: "rcli_unknown",
  });
  expect(unknown.json).toMatchObject({ code: "invalid_client" });
  const absent = await harness.request(owner, "PUT", "/v1/certificates/rcrt_unknown/client", { clientId: other.id });
  expect(absent.status).toBe(404);
});

test("the vendor's own issuer certificate can't be given to a client, so it renews with the same sub", async () => {
  const setup = await imported();
  const client = await createClient(setup.owner);
  const key = await generateKeyPair();
  const ownRequest = (sub?: string) =>
    issuerRequestFor({
      key,
      product: setup.product,
      mode: "live",
      ...(sub === undefined ? {} : { sub }),
      want: { ...RESELLER_WANT, cap: ["license.issue", "artifact.sign"] },
      now: numericDate(harness.clock.now),
    });
  const signOwn = async (request: string) =>
    harness.request<Signed>(setup.owner, "POST", "/v1/certificates", {
      rootKid: setup.root.kid,
      clientId: null,
      request,
      ...TERMS,
    });
  const own = await signOwn(await ownRequest());
  expect(own.status).toBe(201);
  const assigned = await harness.request(setup.owner, "PUT", `/v1/certificates/${own.json.id}/client`, {
    clientId: client.id,
  });
  expect(assigned.status).toBe(422);
  expect(assigned.json).toMatchObject({ code: "invalid_client" });
  const renewed = await signOwn(await ownRequest(own.json.sub));
  expect(renewed.status).toBe(201);
  expect(renewed.json).toMatchObject({ sub: own.json.sub, clientId: null });
});

test("a reseller certificate carries the ceiling of the owner and only its two capabilities", async () => {
  const setup = await imported();
  const client = await createClient(setup.owner);
  const request = await resellerRequest(setup, {
    want: { cap: ["license.issue", "report.sign", "artifact.sign", "brand.sign"] as never },
  });
  const signed = await signFor(setup, client.id, request);
  expect(signed.status).toBe(201);
  const claims = await readCertificate(signed.json.certificate, {
    product: setup.product,
    publicKey: setup.root.publicKey,
    now: numericDate(harness.clock.now),
  });
  expect(claims).toMatchObject({
    cap: ["license.issue", "report.sign"],
    features: ["reports"],
    limits: { seats: 50 },
    mac: 5,
    mdl: 90 * SECONDS.day,
    grace: 30 * SECONDS.day,
  });
  const [logged] = await harness.deps.db
    .select()
    .from(rootSignatures)
    .where(eq(rootSignatures.subject, signed.json.sub));
  expect(logged).toMatchObject({ rootKid: setup.root.kid, typ: "issuer+jwt" });
  const roots = await harness.deps.db.select().from(rootKeys).where(eq(rootKeys.kid, setup.root.kid));
  expect(roots[0]?.subs).toContain(signed.json.sub);
});

test("signing says who it is for: a reseller request never passes as the vendor's own issuer", async () => {
  const setup = await imported();
  const client = await createClient(setup.owner);
  const base = { rootKid: setup.root.kid, ...TERMS };
  const request = await resellerRequest(setup);

  const omitted = await harness.request(setup.owner, "POST", "/v1/certificates", { ...base, request });
  expect(omitted.status).toBe(400);
  const noCeiling = await harness.request(setup.owner, "POST", "/v1/certificates", {
    ...base,
    clientId: client.id,
    request,
  });
  expect(noCeiling.status).toBe(400);
  const ownWithCeiling = await harness.request(setup.owner, "POST", "/v1/certificates", {
    ...base,
    clientId: null,
    request,
    ceiling: CEILING,
  });
  expect(ownWithCeiling.status).toBe(400);
  const byPrefix = await harness.request(setup.owner, "POST", "/v1/certificates", { ...base, clientId: null, request });
  expect(byPrefix.status).toBe(422);
  expect(byPrefix.json).toMatchObject({ code: "invalid_client" });
  const byCapability = await harness.request(setup.owner, "POST", "/v1/certificates", {
    ...base,
    clientId: null,
    request: await resellerRequest(setup, { sub: fixtureId(random, "iss_") }),
  });
  expect(byCapability.json).toMatchObject({ code: "invalid_client" });

  const narrow = await signFor(
    setup,
    client.id,
    await resellerRequest(setup, { want: { cap: ["license.issue"] as never } }),
  );
  expect(narrow.status).toBe(422);
  expect(narrow.json).toMatchObject({ code: "invalid_issuer_request" });
  const badFeature = await signFor(setup, client.id, undefined, { ceiling: { ...CEILING, features: ["Not A Key"] } });
  expect(badFeature.status).toBe(400);
  expect(await harness.deps.db.select().from(rootSignatures)).toHaveLength(
    (await harness.deps.db.select().from(rootCertificates)).length,
  );
});

test("a sub certified with another key is refused instead of replaced with a sub the server does not know", async () => {
  const setup = await imported();
  const client = await createClient(setup.owner);
  const sub = fixtureId(random, "rsli_");
  expect((await signFor(setup, client.id, await resellerRequest(setup, { sub }))).status).toBe(201);
  const other = await signFor(setup, client.id, await resellerRequest(setup, { sub }));
  expect(other.status).toBe(409);
  expect(other.json).toMatchObject({ code: "issuer_sub_taken" });
});

test("the certificate is exported as a file with the token, and the vendor's own issuer has no client", async () => {
  const setup = await imported();
  const client = await createClient(setup.owner, "export-file");
  const signed = await signFor(setup, client.id);
  const cookie = [...setup.owner.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  const file = await harness.app.request(`${ORIGIN}/v1/certificates/${signed.json.id}/file`, { headers: { cookie } });
  expect(file.status).toBe(200);
  expect(file.headers.get("content-disposition")).toBe(
    `attachment; filename="export-file-live-${signed.json.sub}.jwt"`,
  );
  expect(await file.text()).toBe(signed.json.certificate);
  const anonymous = await harness.app.request(`${ORIGIN}/v1/certificates/${signed.json.id}/file`);
  expect(anonymous.status).toBe(401);

  const own = await harness.request<Signed>(setup.owner, "POST", "/v1/certificates", {
    rootKid: setup.root.kid,
    clientId: null,
    request: await issuerRequestFor({
      key: await generateKeyPair(),
      product: setup.product,
      mode: "live",
      want: { ...RESELLER_WANT, cap: ["license.issue", "artifact.sign"] },
      now: numericDate(harness.clock.now),
    }),
    ...TERMS,
  });
  expect(own.status).toBe(201);
  expect(own.json.sub.startsWith("iss_")).toBe(true);
  const listed = await harness.request<{ id: string; clientId: string | null; cap: string[]; sub: string }[]>(
    setup.owner,
    "GET",
    "/v1/certificates",
  );
  const row = (id: string) => listed.json.find((certificate) => certificate.id === id);
  expect(row(own.json.id)).toMatchObject({ clientId: null, cap: ["license.issue", "artifact.sign"] });
  expect(row(signed.json.id)).toMatchObject({ clientId: client.id, cap: ["license.issue", "report.sign"] });
  const everything = JSON.stringify(listed.json);
  expect(everything).not.toContain(setup.root.privateKey);
});

test("the routes need the owner", async () => {
  for (const [method, path] of [
    ["GET", "/v1/clients"],
    ["GET", "/v1/certificates"],
  ] as const) {
    expect((await harness.request(null, method, path)).json).toMatchObject({ code: "unauthenticated" });
  }
});

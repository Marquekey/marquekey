import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { pngOf, woff2Of } from "@marquekey/brand/fixtures";
import { distributionBrandVersions, distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { productModes } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { revocationLists } from "@marquekey/db/trust";
import { BRAND_TYP, type BrandClaims } from "@marquekey/format/schemas";
import { formatBundle, parseBundle, parseCompactJws, signLicense } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  distributionPolicy,
  generateKeyPair,
  issuerRequestFor,
  readBrandDocument,
  readDistributionCertificate,
  readRevocationList,
  signBrandDocument,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { eventsOf } from "../../infra/testing/fixtures.ts";
import { type TestPrincipal, type TestResponse, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { instanceJkt, rootSigner, type Setup, withRoot } from "../../trust/testing/trust.fixtures.ts";
import { activeSigner } from "../../trust/trust.sign.ts";
import { checkDistributionCertificates } from "./distribution.renewal.ts";
import { storedZip } from "./distribution.zip.ts";

const harness = useHarness("distribution");
let marquekeyIssuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(marquekeyIssuers.map((issuer) => issuer.close()));
  marquekeyIssuers = [];
});

const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>';
const SCRIPTED = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
const BRAND_SCHEMA = {
  type: "object",
  required: ["productName", "colors"],
  additionalProperties: false,
  properties: {
    productName: { type: "string", minLength: 1 },
    supportUrl: { type: "string", format: "uri" },
    colors: {
      type: "object",
      required: ["primary"],
      properties: { primary: { type: "string", pattern: "^#[0-9a-f]{6}$" } },
    },
  },
};
const ASSET_SLOTS = {
  favicon: { required: true, types: ["svg", "png"], maxWidth: 256, maxHeight: 256 },
  logo_light: { types: ["svg"], maxBytes: 512 },
};
const BRAND = { productName: "Example Platform", colors: { primary: "#2563eb" } };

interface BrandView {
  id: string;
  name: string;
  currentVersion: number;
  current: {
    version: number;
    schemaVersion: number;
    brand: Record<string, unknown>;
    assets: Record<string, string>;
    isSigned: boolean;
    exp: string | null;
  };
}

interface Signed {
  bundle: string;
  expiresAt: string;
  issuer: string;
  assets: { kind: string; path: string; sha256: string }[];
}

interface IssuerView {
  kid: string;
  status: string;
  custody: string;
  exp: string;
}

const encode = (text: string | Uint8Array) => Buffer.from(text).toString("base64");

const png = (width: number, height: number) => pngOf(width, height, 64);

function hashOf(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

async function createSchema(setup: Setup, schema: unknown = BRAND_SCHEMA, assetSlots: unknown = ASSET_SLOTS) {
  return harness.request(setup.owner, "POST", "/v1/distribution/schemas", {
    productId: setup.scope.productId,
    schema,
    assetSlots,
  });
}

async function withSchema() {
  const setup = await withRoot(harness);
  expect((await createSchema(setup)).status).toBe(201);
  return setup;
}

async function createIssuer(setup: Setup) {
  const created = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
    productId: setup.scope.productId,
  });
  expect([created.status, created.text]).toEqual([201, created.text]);
  return created.json as IssuerView;
}

async function saveBrand(setup: Setup, overrides: Record<string, unknown> = {}) {
  return harness.request(setup.owner, "POST", "/v1/distribution/brands", {
    productId: setup.scope.productId,
    name: "Example",
    brand: BRAND,
    assets: { favicon: { data: encode(FAVICON) } },
    ...overrides,
  });
}

async function newBrand(setup: Setup, overrides: Record<string, unknown> = {}) {
  const created = await saveBrand(setup, overrides);
  expect([created.status, created.text]).toEqual([201, created.text]);
  return created.json as BrandView;
}

function sign(setup: Setup, id: string, body: Record<string, unknown> = {}) {
  return harness.request(setup.owner, "POST", `/v1/distribution/brands/${id}/sign`, body);
}

function inDays(days: number) {
  return addDays(harness.clock.now(), days);
}

function expectProblem(response: TestResponse, status: number, code: string) {
  expect([response.status, (response.json as { code?: string }).code]).toEqual([status, code]);
}

function pathOf(response: TestResponse) {
  return (response.json as { path?: string }).path;
}

describe("brand bundle signing", () => {
  test("a signed brand bundle verifies against its certificate and root, with the hash of each asset", async () => {
    const setup = await withSchema();
    const { kid } = await createIssuer(setup);
    const brand = await newBrand(setup);
    const response = await sign(setup, brand.id);
    expect(response.status).toBe(200);
    const signed = response.json as Signed;
    const parts = parseBundle(signed.bundle, BRAND_TYP);
    expect(signed.bundle.split("~")).toHaveLength(3);
    const certificate = await readDistributionCertificate(parts.certificate, {
      product: setup.scope.productId,
      publicKey: setup.publicKey,
    });
    expect(certificate).toMatchObject({ sub: kid, cap: ["brand.sign"], features: [], limits: {}, mac: 1 });
    const claims = await readBrandDocument(parts.leaf, { jwk: certificate.cnf.jwk });
    expect(claims).toMatchObject({
      iss: kid,
      aud: setup.scope.productId,
      mod: "test",
      sub: brand.id,
      ver: 1,
      brand: BRAND,
      assets: [{ kind: "favicon", path: "favicon.svg", sha256: hashOf(FAVICON) }],
    });
    expect(claims.exp).toBe(certificate.exp);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(certificate.mdl);
    const [event] = await eventsOf(harness, setup.scope.vendorId, "distribution.brand_signed");
    expect(event?.data).toMatchObject({ brandId: brand.id, kid, assets: [{ kind: "favicon" }] });
  });

  test("the brand cannot outlive the issuer certificate, and its expiry is in the future", async () => {
    const setup = await withSchema();
    const issuer = await createIssuer(setup);
    const brand = await newBrand(setup);
    const past = await sign(setup, brand.id, { expiresAt: inDays(-1).toISOString() });
    expectProblem(past, 400, "invalid_request");
    const late = new Date(new Date(issuer.exp).getTime() + 1000);
    expectProblem(await sign(setup, brand.id, { expiresAt: late.toISOString() }), 400, "invalid_request");
    const allowed = await sign(setup, brand.id, { expiresAt: inDays(90).toISOString() });
    expect((allowed.json as Signed).expiresAt).toBe(inDays(90).toISOString());
  });

  test("signing needs an active issuer, and an expired one does not sign", async () => {
    const setup = await withSchema();
    const brand = await newBrand(setup);
    expectProblem(await sign(setup, brand.id), 409, "distribution_issuer_missing");
    const issuer = await createIssuer(setup);
    await harness.db
      .update(distributionIssuers)
      .set({ exp: inDays(-1) })
      .where(eq(distributionIssuers.kid, issuer.kid));
    expectProblem(await sign(setup, brand.id), 409, "distribution_issuer_missing");
  });

  test("the schema validation stops the brand with the path of the field, and unknown fields too", async () => {
    const setup = await withSchema();
    const color = await saveBrand(setup, { brand: { productName: "A", colors: { primary: "red" } } });
    expectProblem(color, 422, "brand_schema_invalid");
    expect(pathOf(color)).toBe("/colors/primary");
    const missing = await saveBrand(setup, { brand: { colors: { primary: "#000000" } } });
    expect(pathOf(missing)).toBe("/productName");
    const unknown = await saveBrand(setup, { brand: { ...BRAND, tagline: "Hi" } });
    expect(pathOf(unknown)).toBe("/tagline");
    const url = await saveBrand(setup, { brand: { ...BRAND, supportUrl: "not a url" } });
    expect(pathOf(url)).toBe("/supportUrl");
    expect((await saveBrand(setup, { brand: { ...BRAND, supportUrl: "https://acme.example" } })).status).toBe(201);
  });

  test("a brand that does not fit in a signed document stops when it is saved", async () => {
    const setup = await withRoot(harness);
    await createSchema(setup, { type: "object" }, {});
    const tooLarge = await saveBrand(setup, { brand: { text: "x".repeat(60_000) }, assets: {} });
    expectProblem(tooLarge, 422, "brand_schema_invalid");
    let deep: Record<string, unknown> = {};
    for (let depth = 0; depth < 70; depth += 1) {
      deep = { deep };
    }
    expectProblem(await saveBrand(setup, { brand: deep, assets: {} }), 422, "brand_schema_invalid");
  });

  test("assets outside the slots, the types or the limits stop the brand", async () => {
    const setup = await withSchema();
    const without = await saveBrand(setup, { assets: {} });
    expectProblem(without, 422, "brand_asset_invalid");
    expect(without.json).toMatchObject({ slot: "favicon" });
    const unknownSlot = await saveBrand(setup, {
      assets: { favicon: { data: encode(FAVICON) }, font: { data: encode(woff2Of()) } },
    });
    expect(unknownSlot.json).toMatchObject({ code: "brand_asset_invalid", slot: "font" });
    const script = await saveBrand(setup, { assets: { favicon: { data: encode(SCRIPTED) } } });
    expect(script.json).toMatchObject({ code: "brand_asset_invalid", slot: "favicon" });
    const wide = await saveBrand(setup, { assets: { favicon: { data: encode(png(512, 16)) } } });
    expect(wide.json).toMatchObject({ code: "brand_asset_invalid", slot: "favicon" });
    const ico = await saveBrand(setup, {
      assets: { favicon: { data: encode(new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16])) } },
    });
    expect(ico.json).toMatchObject({ code: "brand_asset_invalid", slot: "favicon" });
    const large = `<svg xmlns="http://www.w3.org/2000/svg"><title>${"x".repeat(600)}</title></svg>`;
    const heavy = await saveBrand(setup, {
      assets: { favicon: { data: encode(FAVICON) }, logo_light: { data: encode(large) } },
    });
    expect(heavy.json).toMatchObject({ code: "brand_asset_invalid", slot: "logo_light" });
    const notBase64 = await saveBrand(setup, { assets: { favicon: { data: "@@" } } });
    expect(notBase64.json).toMatchObject({ code: "brand_asset_invalid", slot: "favicon" });
  });

  test("a PNG within the dimensions is stored and signed with its extension", async () => {
    const setup = await withSchema();
    await createIssuer(setup);
    const brand = await newBrand(setup, { assets: { favicon: { data: encode(png(64, 64)) } } });
    const signed = (await sign(setup, brand.id)).json as Signed;
    expect(signed.assets[0]?.path).toBe("favicon.png");
  });
});

describe("brand schemas", () => {
  test("a change creates the next version, and a brand keeps the version it was saved with", async () => {
    const setup = await withSchema();
    const brand = await newBrand(setup);
    const second = await createSchema(setup, { ...BRAND_SCHEMA, additionalProperties: true });
    expect((second.json as { version: number }).version).toBe(2);
    expect(brand.current.schemaVersion).toBe(1);
    const listed = await harness.request(
      setup.owner,
      "GET",
      `/v1/distribution/schemas?productId=${setup.scope.productId}&limit=1`,
    );
    expect(listed.json).toMatchObject({ data: [{ version: 2 }], nextBefore: 2 });
    const older = await harness.request(
      setup.owner,
      "GET",
      `/v1/distribution/schemas?productId=${setup.scope.productId}&before=2`,
    );
    expect(older.json).toMatchObject({ data: [{ version: 1 }], nextBefore: null });
    const patched = await harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
      brand: { ...BRAND, tagline: "Now allowed" },
    });
    expect((patched.json as BrandView).current.schemaVersion).toBe(2);
  });

  test("a schema that does not compile, repeats risky patterns or misuses a slot is refused with its path", async () => {
    const setup = await withRoot(harness);
    expectProblem(await createSchema(setup, { type: "string" }), 422, "distribution_schema_invalid");
    expectProblem(await createSchema(setup, { type: "object", nonsense: 1 }), 422, "distribution_schema_invalid");
    const remote = await createSchema(setup, { type: "object", $ref: "https://evil.example/schema.json" });
    expectProblem(remote, 422, "distribution_schema_invalid");
    const format = { type: "object", properties: { a: { type: "string", format: "made-up" } } };
    expectProblem(await createSchema(setup, format), 422, "distribution_schema_invalid");
    for (const pattern of ["(a+)+$", "(a|aa)*", "(x*)*", "((a?))+", "(.)\\1"]) {
      const risky = await createSchema(setup, { type: "object", properties: { a: { type: "string", pattern } } });
      expectProblem(risky, 422, "distribution_schema_invalid");
      expect(pathOf(risky)).toBe("/properties/a/pattern");
    }
    const bySlot = await createSchema(setup, { type: "object" }, { font: { types: ["svg"] } });
    expectProblem(bySlot, 422, "distribution_schema_invalid");
    expect(pathOf(bySlot)).toBe("/assetSlots/font/types");
    expect(
      (await createSchema(setup, { type: "object", properties: { a: { pattern: "^(ab)+[a-z]+$" } } })).status,
    ).toBe(201);
  });

  test("the schema size is a setting and a brand without a schema is refused", async () => {
    const setup = await withRoot(harness);
    expectProblem(await saveBrand(setup), 409, "distribution_schema_missing");
    await harness.db
      .insert(instanceSettings)
      .values({ key: "distribution.schemaMaxBytes", value: 4_096 })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 4_096 } })
      .catch(() => {});
    const huge = await createSchema(setup, { type: "object", title: "x".repeat(40_000) });
    expectProblem(huge, 422, "distribution_schema_invalid");
  });
});

describe("history and restore", () => {
  test("each change creates a version; a rename or an equal save does not; restore creates a new one", async () => {
    const setup = await withSchema();
    await createIssuer(setup);
    const brand = await newBrand(setup);
    const first = (await sign(setup, brand.id)).json as Signed;
    const rename = await harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
      name: "Renamed",
    });
    expect(rename.json).toMatchObject({ name: "Renamed", currentVersion: 1, current: { isSigned: true } });
    const same = await harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, { brand: BRAND });
    expect((same.json as BrandView).currentVersion).toBe(1);
    const changed = await harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
      brand: { ...BRAND, productName: "Second" },
    });
    expect(changed.json).toMatchObject({ currentVersion: 2, current: { isSigned: false, version: 2 } });
    const restored = await harness.request(setup.owner, "POST", `/v1/distribution/brands/${brand.id}/restore/1`);
    expect(restored.json).toMatchObject({
      currentVersion: 3,
      current: { version: 3, isSigned: false, brand: BRAND, assets: { favicon: hashOf(FAVICON) } },
    });
    const missing = await harness.request(setup.owner, "POST", `/v1/distribution/brands/${brand.id}/restore/9`);
    expectProblem(missing, 404, "not_found");
    const versions = await harness.request(setup.owner, "GET", `/v1/distribution/brands/${brand.id}/versions?limit=2`);
    expect(versions.json).toMatchObject({ data: [{ version: 3 }, { version: 2 }], nextBefore: 2 });
    const [event] = await eventsOf(harness, setup.scope.vendorId, "distribution.brand_restored");
    expect(event?.data).toMatchObject({ brandId: brand.id, fromVersion: 1, version: 3 });
    const second = (await sign(setup, brand.id)).json as Signed;
    const claims = parseCompactJws(parseBundle(second.bundle, BRAND_TYP).leaf, BRAND_TYP).payload;
    expect(claims.ver).toBe(3);
    expect(second.bundle).not.toBe(first.bundle);
  });

  test("two concurrent changes of the same brand both reach the last version", async () => {
    const setup = await withSchema();
    const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle r="4"/></svg>';
    for (let round = 0; round < 4; round += 1) {
      const brand = await newBrand(setup, { name: `Concurrent ${round}` });
      const [renamed, withLogo] = await Promise.all([
        harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
          brand: { ...BRAND, productName: "Second" },
        }),
        harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
          assets: { logo_light: { data: encode(logo) } },
        }),
      ]);
      expect([renamed.status, withLogo.status]).toEqual([200, 200]);
      const final = (await harness.request(setup.owner, "GET", `/v1/distribution/brands/${brand.id}`))
        .json as BrandView;
      expect(final.currentVersion).toBe(3);
      expect(final.current.brand.productName).toBe("Second");
      expect(final.current.assets.logo_light).toBe(hashOf(logo));
    }
  });

  test("a slot can be replaced and removed, and a required slot stays", async () => {
    const setup = await withSchema();
    const brand = await newBrand(setup);
    const path = `/v1/distribution/brands/${brand.id}`;
    const added = await harness.request(setup.owner, "PATCH", path, {
      assets: { logo_light: { data: encode(FAVICON) } },
    });
    expect((added.json as BrandView).current.assets).toEqual({ favicon: hashOf(FAVICON), logo_light: hashOf(FAVICON) });
    const removed = await harness.request(setup.owner, "PATCH", path, { assets: { logo_light: null } });
    expect((removed.json as BrandView).current.assets).toEqual({ favicon: hashOf(FAVICON) });
    const required = await harness.request(setup.owner, "PATCH", path, { assets: { favicon: null } });
    expectProblem(required, 422, "brand_asset_invalid");
  });
});

describe("bundle .zip", () => {
  test("an unsigned version has no bundle; a signed one downloads with its assets, even after a newer version", async () => {
    const setup = await withSchema();
    await createIssuer(setup);
    const brand = await newBrand(setup);
    const path = `/v1/distribution/brands/${brand.id}/bundle`;
    expectProblem(await harness.request(setup.owner, "GET", path), 409, "distribution_brand_not_signed");
    const signed = (await sign(setup, brand.id)).json as Signed;
    await harness.request(setup.owner, "PATCH", `/v1/distribution/brands/${brand.id}`, {
      brand: { ...BRAND, productName: "Second" },
    });
    const current = await harness.request(setup.owner, "GET", path);
    expectProblem(current, 409, "distribution_brand_not_signed");
    const first = await harness.request(setup.owner, "GET", `${path}?version=1`);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/zip");
    expect(first.headers.get("content-disposition")).toContain(`${brand.id}-v1.zip`);
    expect(first.text).toContain(signed.bundle);
    expect(first.text).toContain(FAVICON);
    expect(first.text).toContain("brand.bundle");
    expect(first.text).toContain("favicon.svg");
  });

  test("the zip is a stored archive with valid checksums", async () => {
    const entries = [
      { name: "brand.bundle", bytes: new TextEncoder().encode("mkb1~a~b") },
      { name: "favicon.png", bytes: png(16, 16) },
    ];
    const zip = storedZip(entries, new Date("2026-03-04T05:06:08Z"));
    const view = Buffer.from(zip);
    const end = view.length - 22;
    expect(view.readUInt32LE(end)).toBe(0x06054b50);
    expect(view.readUInt16LE(end + 10)).toBe(2);
    let at = view.readUInt32LE(end + 16);
    const read: Record<string, string> = {};
    for (let index = 0; index < 2; index += 1) {
      expect(view.readUInt32LE(at)).toBe(0x02014b50);
      const checksum = view.readUInt32LE(at + 16);
      const size = view.readUInt32LE(at + 24);
      const nameLength = view.readUInt16LE(at + 28);
      const offset = view.readUInt32LE(at + 42);
      const name = view.toString("utf8", at + 46, at + 46 + nameLength);
      const start = offset + 30 + view.readUInt16LE(offset + 26);
      const bytes = view.subarray(start, start + size);
      expect(crc32(bytes)).toBe(checksum);
      read[name] = bytes.toString("latin1");
      at += 46 + nameLength;
    }
    expect(read["brand.bundle"]).toBe("mkb1~a~b");
    expect(Object.keys(read)).toEqual(["brand.bundle", "favicon.png"]);
  });
});

describe("a distribution issuer does not sign licenses", () => {
  test("a license signed with its key fails with issuer_capability_missing, and the license signer never picks it", async () => {
    const setup = await withSchema();
    const issuer = await createIssuer(setup);
    const brand = await newBrand(setup);
    const signed = (await sign(setup, brand.id)).json as Signed;
    const { certificate } = parseBundle(signed.bundle, BRAND_TYP);
    const pair = await generateKeyPair();
    const root = await rootSigner(harness, setup);
    const now = numericDate(harness.clock.now());
    const policy = distributionPolicy(30 * SECONDS.day);
    const request = await issuerRequestFor({
      key: pair,
      product: setup.scope.productId,
      mode: "test",
      sub: issuer.kid,
      want: policy,
      now,
    });
    const own = await signIssuerCertificate(root, {
      product: setup.scope.productId,
      request,
      policy,
      now,
      lifetimeSeconds: 30 * SECONDS.day,
      graceSeconds: 0,
      newSub: () => issuer.kid,
    });
    const jkt = await instanceJkt();
    const license = await signLicense(
      {
        iss: issuer.kid,
        aud: setup.scope.productId,
        sub: "lic_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
        jti: "doc_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
        mod: "test",
        cnf: { jkt },
        iat: now,
        nbf: now,
        exp: now + SECONDS.day,
        grace: 0,
        plan: "plan",
        cus: "cus",
        features: [],
        limits: {},
        src: "https://acme.example",
      },
      pair.signingKey,
    );
    const bundle = formatBundle({ leafTyp: "license+jwt", certificate: own.token, leaf: license });
    const verified = await verifyBundle(bundle, {
      product: setup.scope.productId,
      roots: [setup.publicKey],
      instance: jkt,
      now,
    }).catch((error: { code?: string }) => error.code);
    expect(verified).toBe("issuer_capability_missing");
    const signer = await harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, null));
    expect(signer.kid).toBe(setup.activeKid);
    expect(signer.kid).not.toBe(issuer.kid);
    expect(parseCompactJws(certificate, "issuer+jwt").payload.cap).toEqual(["brand.sign"]);
  });

  test("the certificate lives distribution.certificateDays and a new issuer retires the previous one", async () => {
    const setup = await withSchema();
    const first = await createIssuer(setup);
    expect(new Date(first.exp).getTime()).toBe(inDays(1_095).getTime());
    const second = await createIssuer(setup);
    const listed = await harness.request(
      setup.owner,
      "GET",
      `/v1/distribution/issuers?productId=${setup.scope.productId}`,
    );
    const statuses = Object.fromEntries(
      (listed.json as { data: IssuerView[] }).data.map(({ kid, status }) => [kid, status]),
    );
    expect(statuses).toEqual({ [first.kid]: "retired", [second.kid]: "active" });
  });

  test("the check job renews the certificate of the same kid before it expires and signing goes on", async () => {
    const setup = await withSchema();
    const issuer = await createIssuer(setup);
    const brand = await newBrand(setup);
    const start = harness.clock.now();
    try {
      const current = async () =>
        (await harness.db.select().from(distributionIssuers).where(eq(distributionIssuers.kid, issuer.kid)))[0];
      harness.clock.set(addDays(new Date(issuer.exp), -61));
      await checkDistributionCertificates(harness.deps);
      expect((await current())?.exp?.toISOString()).toBe(issuer.exp);
      harness.clock.set(addDays(new Date(issuer.exp), -59));
      await checkDistributionCertificates(harness.deps);
      const row = await current();
      expect(row?.status).toBe("active");
      expect(row?.exp?.getTime()).toBe(inDays(1_095).getTime());
      expect(row?.publicKey).toBe((issuer as IssuerView & { publicKey: string }).publicKey);
      const [event] = await eventsOf(harness, setup.scope.vendorId, "distribution.issuer_renewed");
      expect(event?.data).toMatchObject({ kid: issuer.kid, previousExp: numericDate(new Date(issuer.exp)) });
      const signed = await sign(setup, brand.id, { expiresAt: inDays(400).toISOString() });
      expect(signed.status).toBe(200);
      expect((signed.json as Signed).issuer).toBe(issuer.kid);
    } finally {
      harness.clock.set(start);
    }
  });

  test("revoking publishes the kid in the revocation list and stops signing; the old bundle still downloads", async () => {
    const setup = await withSchema();
    const issuer = await createIssuer(setup);
    const brand = await newBrand(setup);
    await sign(setup, brand.id);
    const revoked = await harness.request(setup.owner, "POST", `/v1/distribution/issuers/${issuer.kid}/revoke`);
    expect(revoked.json).toMatchObject({ status: "revoked" });
    const seq = (revoked.json as { revocationSeq: number }).revocationSeq;
    const [list] = await harness.db
      .select()
      .from(revocationLists)
      .where(and(eq(revocationLists.vendorId, setup.scope.vendorId), eq(revocationLists.seq, seq)));
    const read = await readRevocationList(list?.token ?? "", {
      product: setup.scope.productId,
      mode: "test",
      publicKey: setup.publicKey,
    });
    expect(read.revoked.map(({ kid }) => kid)).toContain(issuer.kid);
    expectProblem(await sign(setup, brand.id), 409, "distribution_issuer_missing");
    expect((await harness.request(setup.owner, "GET", `/v1/distribution/brands/${brand.id}/bundle`)).status).toBe(200);
  });
});

test("an archived environment refuses a new distribution issuer and stores nothing", async () => {
  const owner = harness.principal({ mode: "test" });
  const product = await harness.request(owner, "POST", "/v1/products", { slug: "dist-archived", name: "Archived" });
  const productId = (product.json as { id: string }).id;
  const environment = await harness.request(owner, "POST", "/v1/environments", {
    productId,
    slug: "staging",
    name: "staging",
    color: "#7c3aed",
  });
  expect(environment.status).toBe(201);
  const inStaging = { ...owner, mode: "e_staging" } as TestPrincipal;
  expect((await harness.request(inStaging, "POST", "/v1/distribution/issuers", { productId })).status).toBe(201);
  expect((await harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId })).status).toBe(
    200,
  );
  const refused = await harness.request(inStaging, "POST", "/v1/distribution/issuers", { productId });
  expectProblem(refused, 409, "environment_archived");
  const stored = await harness.db
    .select()
    .from(distributionIssuers)
    .where(eq(distributionIssuers.productId, productId));
  expect(stored).toHaveLength(1);
});

describe("chain mode: the issuer lives in the root app", () => {
  async function chainIssuer(setup: Setup) {
    const pair = await generateKeyPair();
    const root = await rootSigner(harness, setup);
    await harness.db
      .update(productModes)
      .set({ trustMode: "chain" })
      .where(and(eq(productModes.vendorId, setup.scope.vendorId), eq(productModes.productId, setup.scope.productId)));
    const now = numericDate(harness.clock.now());
    const policy = distributionPolicy(365 * SECONDS.day);
    const kid = "dis_01JB7Q2M4X8Z3D5F6G7H8J9K0M";
    const request = await issuerRequestFor({
      key: pair,
      product: setup.scope.productId,
      mode: "test",
      sub: kid,
      want: policy,
      now,
    });
    const { token } = await signIssuerCertificate(root, {
      product: setup.scope.productId,
      request,
      policy,
      now,
      lifetimeSeconds: 365 * SECONDS.day,
      graceSeconds: 0,
      newSub: () => kid,
    });
    return { kid, pair, token };
  }

  test("the server installs the certificate, answers with the request and accepts only its signature", async () => {
    const setup = await withSchema();
    const { kid, pair, token } = await chainIssuer(setup);
    const body = { productId: setup.scope.productId };
    expectProblem(
      await harness.request(setup.owner, "POST", "/v1/distribution/issuers", body),
      409,
      "certificate_missing",
    );
    const installed = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
      ...body,
      certificate: token,
    });
    expect(installed.json).toMatchObject({ kid, custody: "root_app", status: "active" });
    const [stored] = await harness.db.select().from(distributionIssuers).where(eq(distributionIssuers.kid, kid));
    expect(stored?.privateKeyEnc).toBeNull();
    const brand = await newBrand(setup);
    const asked = await sign(setup, brand.id);
    expectProblem(asked, 409, "distribution_root_signature_required");
    const request = (asked.json as { request: Omit<Parameters<typeof signBrandDocument>[1], "now" | "verifyWith"> })
      .request;
    expect(request).toMatchObject({ kid, sub: brand.id, ver: 1, brand: BRAND });
    const now = numericDate(harness.clock.now());
    const document = await signBrandDocument(
      (message) =>
        crypto.subtle.sign("Ed25519", pair.signingKey, message as BufferSource).then((bytes) => new Uint8Array(bytes)),
      { ...request, now, verifyWith: pair.jwk },
    );
    const other = await signBrandDocument(
      (message) =>
        crypto.subtle.sign("Ed25519", pair.signingKey, message as BufferSource).then((bytes) => new Uint8Array(bytes)),
      { ...request, brand: { productName: "Forged" }, now, verifyWith: pair.jwk },
    );
    expectProblem(await sign(setup, brand.id, { document: other.token }), 422, "distribution_signature_invalid");
    const accepted = await sign(setup, brand.id, { document: document.token });
    expect([accepted.status, accepted.text]).toEqual([200, accepted.text]);
    expect((accepted.json as Signed).issuer).toBe(kid);
    const [version] = await harness.db
      .select()
      .from(distributionBrandVersions)
      .where(eq(distributionBrandVersions.distributionBrandId, brand.id));
    expect(version?.token).toBe(document.token);
    expect(parseCompactJws(version?.token ?? "", BRAND_TYP).payload.iss).toBe(kid);
  });

  test("a certificate with license.issue, or of another root, is refused", async () => {
    const setup = await withSchema();
    const { token } = await chainIssuer(setup);
    const body = { productId: setup.scope.productId };
    const foreign = await withRoot(harness);
    await harness.db
      .update(productModes)
      .set({ trustMode: "chain" })
      .where(eq(productModes.productId, foreign.scope.productId));
    const refused = await harness.request(foreign.owner, "POST", "/v1/distribution/issuers", {
      productId: foreign.scope.productId,
      certificate: token,
    });
    expectProblem(refused, 422, "invalid_certificate");
    const licenseCertificate = (await harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, null)))
      .certificate;
    const license = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
      ...body,
      certificate: licenseCertificate,
    });
    expectProblem(license, 422, "invalid_certificate");
  });
});

describe("without resellers.brands", () => {
  test("writes answer feature_not_licensed, reads and the signed bundle stay, and nothing is deleted", async () => {
    const setup = await withSchema();
    const issuer = await createIssuer(setup);
    const brand = await newBrand(setup);
    await sign(setup, brand.id);
    const marquekey = await startMarquekeyIssuer(harness.clock.now);
    marquekeyIssuers.push(marquekey);
    const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [marquekey.publicKey] };
    const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
    const productId = setup.scope.productId;
    const writes: [string, string, unknown][] = [
      ["POST", "/v1/distribution/issuers", { productId }],
      ["POST", "/v1/distribution/schemas", { productId, schema: BRAND_SCHEMA }],
      ["POST", "/v1/distribution/brands", { productId, name: "New", brand: BRAND }],
      ["PATCH", `/v1/distribution/brands/${brand.id}`, { name: "Locked" }],
      ["POST", `/v1/distribution/brands/${brand.id}/sign`, {}],
      ["POST", `/v1/distribution/brands/${brand.id}/restore/1`, undefined],
    ];
    for (const [method, path, body] of writes) {
      const refused = await app.request(setup.owner, method, path, body);
      expect(refused.json).toMatchObject({ code: "feature_not_licensed", capability: "resellers.brands" });
    }
    const reads = [
      `/v1/distribution/issuers?productId=${productId}`,
      `/v1/distribution/schemas?productId=${productId}`,
      "/v1/distribution/brands",
      `/v1/distribution/brands/${brand.id}`,
      `/v1/distribution/brands/${brand.id}/versions`,
      `/v1/distribution/brands/${brand.id}/bundle`,
    ];
    for (const path of reads) {
      expect((await app.request(setup.owner, "GET", path)).status).toBe(200);
    }
    const revoked = await app.request(setup.owner, "POST", `/v1/distribution/issuers/${issuer.kid}/revoke`);
    expect(revoked.status).toBe(200);
  });
});

test("the claims of a signed document pass the frozen schema", async () => {
  const setup = await withSchema();
  await createIssuer(setup);
  const brand = await newBrand(setup);
  const signed = (await sign(setup, brand.id)).json as Signed;
  const { leaf } = parseBundle(signed.bundle, BRAND_TYP);
  const payload = parseCompactJws(leaf, BRAND_TYP).payload as unknown as BrandClaims;
  expect(payload.nbf).toBeLessThanOrEqual(payload.iat);
  expect(payload.exp).toBeLessThanOrEqual(numericDate(inDays(1_095)));
});

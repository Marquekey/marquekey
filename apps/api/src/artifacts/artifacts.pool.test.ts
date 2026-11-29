import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeArtifact, makeArtifactFile } from "@marquekey/db/testing/artifacts.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { signInstanceRequest } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { activationFixtures, newInstance } from "../activations/testing/activations.fixtures.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { FIXED_NOW, type Harness, openHarness, type TestResponse } from "../infra/testing.ts";
import { keyedLicense, offlineShop, portalCall } from "../portal/testing/portal.fixtures.ts";
import { newBuyer } from "../stripe-events/testing/stripe-events.fixtures.ts";

const PUBLIC_URL = "https://marquekey.test";
const POOL_SIZE = 2;
const CONCURRENT = 20;
const STALL_MS = 15_000;
const random = seededRandom("artifacts_pool");
const harness = {} as Harness;
const fixtures = activationFixtures(harness);

beforeAll(async () => {
  Object.assign(harness, await openHarness("artifacts_pool", ROUTE_MODULES, { poolSize: POOL_SIZE }));
  harness.clock.set(FIXED_NOW);
});

afterAll(async () => {
  await harness.close?.();
}, 120_000);

const bytes = new TextEncoder().encode("the release");

async function publishedRelease(setup: Awaited<ReturnType<typeof fixtures.licensed>>) {
  const created = await harness.request(setup.owner, "POST", "/v1/artifacts", {
    productId: setup.scope.productId,
    name: "App",
    slug: "app",
    version: "1.0.0",
  });
  const releaseId = (created.json as { id: string }).id;
  const file = await harness.request(setup.owner, "POST", `/v1/artifacts/${releaseId}/files`, {
    platform: "linux-amd64",
    filename: "app-linux-amd64.tar.gz",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const { id: fileId, upload } = file.json as { id: string; upload: { url: string } };
  const uploaded = await harness.app.request(`${PUBLIC_URL}${new URL(upload.url).pathname}`, {
    method: "PUT",
    headers: {
      ...(await harness.credentialHeaders(setup.owner)),
      [CLIENT_IP_HEADER]: "203.0.113.10",
      "content-type": "application/octet-stream",
    },
    body: bytes as BodyInit,
  });
  expect(uploaded.status).toBe(200);
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${releaseId}/publish`)).status).toBe(200);
  return fileId;
}

async function instanceCaller() {
  const setup = await fixtures.licensed();
  const instance = await newInstance();
  const request = await fixtures.activationRequest(setup, instance);
  expect((await harness.request(null, "POST", "/v1/instance/activate", { request: request.token })).status).toBe(201);
  const fileId = await publishedRelease(setup);
  const signed = async (method: "GET" | "POST", path: string) => {
    const body = method === "POST" ? {} : undefined;
    const headers = await signInstanceRequest({
      method,
      url: `${PUBLIC_URL}${path}`,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      license: setup.license.id,
      epoch: 0,
      jwk: instance.key.jwk,
      privateKey: instance.key.signingKey,
      now: numericDate(harness.clock.now()),
    });
    return harness.request(null, method, path, body, { headers });
  };
  return { setup, fileId, signed };
}

async function portalCaller() {
  const s = await offlineShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ portalDownloadsEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  const who = await newBuyer(harness, s, random);
  const { license } = await keyedLicense(harness, s, who);
  const artifact = await makeArtifact(s.ctx, {
    status: "published",
    publishedAt: FIXED_NOW,
    access: { states: ["valid", "grace"], plans: [], features: [], public: false, includeTrials: true },
  });
  const file = await makeArtifactFile(s.ctx, { artifact });
  return { licenseId: license.id, fileId: file.id, call: portalCall(harness, s, who) };
}

function withinStall(response: Promise<TestResponse>) {
  return Promise.race([
    response.then((answer) => answer.status),
    new Promise<string>((resolve) => setTimeout(() => resolve("stalled"), STALL_MS)),
  ]);
}

test("twenty artifact reads and downloads at once finish on a pool of two connections", async () => {
  const instance = await instanceCaller();
  const portal = await portalCaller();
  const kinds = [
    () => instance.signed("GET", "/v1/instance/artifacts/latest?slug=app"),
    () => instance.signed("GET", "/v1/instance/artifacts"),
    () => instance.signed("POST", `/v1/instance/artifacts/${instance.fileId}/download`),
    () => portal.call("GET", `/v1/portal/licenses/${portal.licenseId}/downloads`),
    () => portal.call("POST", `/v1/portal/artifact-files/${portal.fileId}/download`, { licenseId: portal.licenseId }),
    () => harness.request(instance.setup.owner, "POST", `/v1/artifact-files/${instance.fileId}/download`, {}),
  ];
  const statuses = await Promise.all(
    Array.from({ length: CONCURRENT }, (_, index) =>
      withinStall((kinds[index % kinds.length] as () => Promise<TestResponse>)()),
    ),
  );
  expect(statuses).toEqual(Array.from({ length: CONCURRENT }, () => 200));
}, 60_000);

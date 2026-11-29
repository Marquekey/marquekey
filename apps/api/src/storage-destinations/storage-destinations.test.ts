import { expect, test } from "bun:test";
import { instanceSettings } from "@marquekey/db/settings";
import { storageDestinations } from "@marquekey/db/storage-destinations";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { createOutboundHttp, isPrivateAddress } from "../infra/outbound-http.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { openS3Store } from "./storage-destinations.s3.ts";
import { testDestination } from "./storage-destinations.service.ts";

const harness = useHarness("storage_destinations");
const random = seededRandom("storage-destinations");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};

const input = (name: string) => ({
  name,
  provider: "s3",
  config: { endpoint: "http://s3.lan.test", bucket: "backups" },
  secrets: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "the-secret-access-key" },
});

test("the secrets of a destination are sealed and never come back", async () => {
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", input("primary"));
  expect(created.status).toBe(201);
  const listed = await harness.request(operator, "GET", "/v1/storage-destinations");
  expect(listed.text).not.toContain("the-secret-access-key");
  expect(listed.text).not.toContain("AKIAEXAMPLE");
  const [row] = await harness.db.select().from(storageDestinations).where(eq(storageDestinations.name, "primary"));
  expect(row?.secretsEnc?.startsWith("v2.")).toBe(true);
  expect(row?.secretsEnc).not.toContain("the-secret-access-key");
  expect((await harness.request(operator, "POST", "/v1/storage-destinations", input("primary"))).status).toBe(400);
  const withPath = { ...input("path"), config: { endpoint: "https://s3.example.test/x", bucket: "backups" } };
  expect((await harness.request(operator, "POST", "/v1/storage-destinations", withPath)).status).toBe(400);
});

test("a destination on a private network is refused until the operator allows it", async () => {
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", {
    ...input("lan"),
    config: { endpoint: "https://s3.lan.test", bucket: "backups" },
  });
  const id = (created.json as { id: string }).id;
  const deps = {
    ...harness.deps,
    outbound: createOutboundHttp({
      resolve: async () => ["10.0.0.7"],
      isAllowed: (address, allowPrivate) => allowPrivate && isPrivateAddress(address),
      connectTo: () => ({ host: "127.0.0.1", port: 1 }),
      plainHttpAllowlist: new Set(),
      limits: async () => ({ timeoutMs: 2000, maxBytes: 1024 * 1024, maxRedirects: 0 }),
    }),
  };
  await expect(testDestination(deps, id)).rejects.toMatchObject({ code: "storage_destination_unreachable" });
  const [row] = await harness.db.select().from(storageDestinations).where(eq(storageDestinations.id, id));
  expect(row?.lastTestOk).toBe(false);
  expect(row?.lastTestFailedStep).toBe("write");
  expect(row?.lastTestMessage).toContain("not allowed");
  expect(row?.lastTestMessage).not.toContain("the-secret-access-key");
});

test("a destination that holds exports and imports cannot be deleted", async () => {
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", input("holds-data"));
  const id = (created.json as { id: string }).id;
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.data.destinationId", value: id, updatedAt: harness.clock.now() });
  expect((await harness.request(operator, "DELETE", `/v1/storage-destinations/${id}`)).status).toBe(409);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.data.destinationId"));
  expect((await harness.request(operator, "DELETE", `/v1/storage-destinations/${id}`)).status).toBe(200);
});

test("a destination chosen for backups cannot be deleted, and the limit of destinations holds", async () => {
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", input("chosen"));
  const id = (created.json as { id: string }).id;
  expect((await harness.request(operator, "PUT", "/v1/backups/destinations", { destinationIds: [id] })).status).toBe(
    200,
  );
  expect((await harness.request(operator, "DELETE", `/v1/storage-destinations/${id}`)).status).toBe(409);
  expect((await harness.request(operator, "PUT", "/v1/backups/destinations", { destinationIds: [] })).status).toBe(200);
  expect((await harness.request(operator, "DELETE", `/v1/storage-destinations/${id}`)).status).toBe(200);
  await harness.db.insert(instanceSettings).values({ key: "storageDestinations.max", value: 1 });
  expect((await harness.request(operator, "POST", "/v1/storage-destinations", input("one-too-many"))).status).toBe(409);
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/storage-destinations")).status).toBe(403);
});

test("listing a destination stops after a fixed number of pages when the endpoint never ends", async () => {
  let calls = 0;
  const outbound = {
    fetch: async () => {
      calls += 1;
      return new Response(
        "<ListBucketResult><Contents><Key>a</Key><Size>1</Size></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>t</NextContinuationToken></ListBucketResult>",
      );
    },
  } as unknown as Parameters<typeof openS3Store>[0];
  const store = openS3Store(
    outbound,
    { endpoint: "http://s3.lan.test", region: "us-east-1", bucket: "backups" } as Parameters<typeof openS3Store>[1],
    { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "the-secret-access-key" },
    { allowPrivate: false, timeoutMs: 1000 },
    () => new Date(),
  );
  const listed = await store.list("probe");
  expect(calls).toBe(10);
  expect(listed).toHaveLength(10);
});

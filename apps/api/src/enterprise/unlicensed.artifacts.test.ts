import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { artifacts } from "@marquekey/db/artifacts";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, count, eq, isNotNull } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { expectLimitReached, type Locked, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_artifacts");
const lab = unlicensedLab(harness);
const random = seededRandom("unlicensed-artifacts");
let counter = 0;

afterEach(lab.reset);

interface Draft {
  id: string;
  file: { id: string; upload: { url: string } };
}

async function vendor() {
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  const product = await harness.request(owner, "POST", "/v1/products", {
    slug: `unl-art-${counter++}`,
    name: "Artifacts",
  });
  expect(product.status).toBe(201);
  return { owner, productId: (product.json as { id: string }).id };
}

async function draft(locked: Locked, owner: TestPrincipal, productId: string): Promise<Draft> {
  counter += 1;
  const created = await locked.app.request(owner, "POST", "/v1/artifacts", {
    productId,
    name: "Server",
    slug: "server",
    version: `1.${counter}.0`,
  });
  expect(created.status, created.text).toBe(201);
  const id = (created.json as { id: string }).id;
  const data = new TextEncoder().encode(`release ${counter}`);
  const added = await locked.app.request(owner, "POST", `/v1/artifacts/${id}/files`, {
    platform: "linux-amd64",
    filename: "server.tar.gz",
    contentType: "application/gzip",
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  });
  expect(added.status, added.text).toBe(201);
  const file = added.json as Draft["file"];
  const path = new URL(file.upload.url).pathname;
  const uploaded = await locked.app.app.request(`https://marquekey.test${path}`, {
    method: "PUT",
    headers: {
      ...(await harness.credentialHeaders(owner)),
      [CLIENT_IP_HEADER]: "203.0.113.10",
      "content-type": "application/octet-stream",
    },
    body: data as BodyInit,
  });
  expect(uploaded.status).toBe(200);
  return { id, file };
}

const published = async (vendorId: string) =>
  (
    await harness.db
      .select({ n: count() })
      .from(artifacts)
      .where(and(eq(artifacts.vendorId, vendorId), isNotNull(artifacts.publishedAt)))
  )[0]?.n ?? 0;

test("the distribution.artifacts limit: up to the limit, one more is 409, two concurrent publishes at the last place leave one and a lower limit unpublishes nothing", async () => {
  const locked = await lab.lock();
  await lab.install(locked, { features: ["distribution.artifacts"], limits: { "distribution.artifacts": 2 } });
  const { owner, productId } = await vendor();
  const [first, second, third, fourth] = [
    await draft(locked, owner, productId),
    await draft(locked, owner, productId),
    await draft(locked, owner, productId),
    await draft(locked, owner, productId),
  ];
  const publish = (release: Draft) => locked.app.request(owner, "POST", `/v1/artifacts/${release.id}/publish`);
  expect((await publish(first as Draft)).status).toBe(200);
  const results = await Promise.all([publish(second as Draft), publish(third as Draft)]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  expectLimitReached(results.find((result) => result.status === 409) ?? results[0]);
  expectLimitReached(await publish(fourth as Draft));
  const before = await published(owner.vendorId);
  expect(before).toBe(2);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["distribution.artifacts"], limits: { "distribution.artifacts": 1 } });
  expect(await published(owner.vendorId)).toBe(before);
  const listed = await locked.app.request(owner, "GET", `/v1/artifacts?productId=${productId}&status=published`);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  expectLimitReached(await publish(fourth as Draft));
});

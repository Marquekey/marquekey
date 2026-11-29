import { beforeEach, expect, test } from "bun:test";
import { instanceSettings } from "@marquekey/db/settings";
import { inArray } from "drizzle-orm";
import { createOutboundHttp } from "../infra/outbound-http.ts";
import { useHarness } from "../infra/testing.ts";
import { openObjectStore } from "./artifacts.storage.ts";

const harness = useHarness("artifacts_storage_cloud");

let connections: string[] = [];
const outbound = createOutboundHttp({
  resolve: async () => ["10.0.0.1"],
  isAllowed: (_address, allowPrivate) => allowPrivate,
  connectTo: (address, port) => {
    connections.push(`${address}:${port}`);
    return { host: "127.0.0.1", port: 9 };
  },
  plainHttpAllowlist: new Set(),
  limits: async () => ({ timeoutMs: 2_000, maxBytes: 1024, maxRedirects: 0 }),
});

beforeEach(async () => {
  connections = [];
  await harness.db
    .delete(instanceSettings)
    .where(inArray(instanceSettings.key, ["instance.profile", "storageDestinations.allowPrivateAddresses"]));
  await harness.db.insert(instanceSettings).values({ key: "storageDestinations.allowPrivateAddresses", value: true });
});

async function putThrough(endpoint: string) {
  const store = await openObjectStore({ ...harness.deps, outbound }, harness.db, {
    kind: "s3",
    verifiedAt: null,
    isDefault: false,
    config: { endpoint, region: "us-east-1", bucket: "probe-bucket" },
    secrets: { accessKeyId: "AKIAPROBE", secretAccessKey: "probe-secret" },
  });
  return store.putBytes(".marquekey-probe/key", new Uint8Array([1, 2, 3])).then(
    () => "",
    (error: unknown) => (error as Error).message,
  );
}

test("self-hosted follows the private address setting of the storage destinations", async () => {
  await putThrough("http://10.0.0.1:9000");
  await putThrough("https://storage.internal.test");
  expect(connections).toEqual(["10.0.0.1:9000", "10.0.0.1:443"]);
});

test("in cloud the artifact storage of a vendor never reaches private addresses nor plain http", async () => {
  await harness.db.insert(instanceSettings).values({ key: "instance.profile", value: "cloud" });
  expect(await putThrough("http://10.0.0.1:9000")).toContain("only https URLs are allowed");
  expect(await putThrough("https://storage.internal.test")).toContain("address that is not allowed");
  expect(connections).toEqual([]);
});

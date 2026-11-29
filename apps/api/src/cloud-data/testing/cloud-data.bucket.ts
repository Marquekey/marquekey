import { afterAll, beforeAll } from "bun:test";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { instanceSettings } from "@marquekey/db/settings";
import type { Deps } from "../../infra/context.ts";
import { createOutboundHttp, isPrivateAddress } from "../../infra/outbound-http.ts";
import type { Harness } from "../../infra/testing.ts";
import { createDestinationAs } from "../../storage-destinations/storage-destinations.service.ts";

export const DATA_BUCKET = "cloud";
export const DATA_FOLDER = "data";

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export function useDataBucket(harness: Harness) {
  const objects = new Map<string, Buffer>();
  const original = {} as Pick<Deps, "outbound">;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://s3.lan.test");
    const key = decodeURIComponent(url.pathname);
    if (request.method === "PUT") {
      objects.set(key, await bodyOf(request));
      response.writeHead(200, { etag: '"x"' }).end();
      return;
    }
    if (request.method === "DELETE") {
      objects.delete(key);
      response.writeHead(204).end();
      return;
    }
    if (url.searchParams.get("list-type") === "2") {
      const prefix = `${key}/${url.searchParams.get("prefix") ?? ""}`;
      const items = [...objects.entries()]
        .filter(([name]) => name.startsWith(prefix))
        .map(
          ([name, body]) => `<Contents><Key>${name.slice(key.length + 1)}</Key><Size>${body.length}</Size></Contents>`,
        )
        .join("");
      response.writeHead(200).end(`<ListBucketResult>${items}<IsTruncated>false</IsTruncated></ListBucketResult>`);
      return;
    }
    const body = objects.get(key);
    response.writeHead(body ? 200 : 404).end(body ?? "");
  });
  const bucket = {
    objects,
    stored: () => [...objects.keys()].filter((key) => key.startsWith(`/${DATA_BUCKET}/${DATA_FOLDER}/`)),
    pathOf: (objectKey: string) => `/${DATA_BUCKET}/${DATA_FOLDER}/${objectKey}`,
    reachable: () => original.outbound,
  };
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    original.outbound = harness.deps.outbound;
    Object.assign(harness.deps, {
      outbound: createOutboundHttp({
        resolve: async () => ["10.0.0.5"],
        isAllowed: (address, allowPrivate) => allowPrivate && isPrivateAddress(address),
        connectTo: () => ({ host: "127.0.0.1", port }),
        plainHttpAllowlist: new Set(),
        limits: async () => ({ timeoutMs: 2000, maxBytes: 1024 * 1024, maxRedirects: 0 }),
      }),
    });
    const destination = await createDestinationAs(
      harness.deps,
      { type: "system" },
      {
        name: "data",
        config: { endpoint: "http://s3.lan.test", region: "us-east-1", bucket: DATA_BUCKET, folder: DATA_FOLDER },
        secrets: { accessKeyId: "AKIATEST", secretAccessKey: "the-secret-access-key" },
      },
    );
    await harness.db
      .insert(instanceSettings)
      .values([
        { key: "cloud.data.destinationId", value: destination.id, updatedAt: harness.clock.now() },
        { key: "storageDestinations.allowPrivateAddresses", value: true, updatedAt: harness.clock.now() },
      ])
      .onConflictDoNothing();
  });
  afterAll(async () => {
    Object.assign(harness.deps, original);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return bucket;
}

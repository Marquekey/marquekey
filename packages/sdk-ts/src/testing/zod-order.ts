import { LICENSE_KEY, PRODUCT, START, startFakeServer } from "./fixtures.ts";

const importSdk = () => import("../index.ts");
const importOpenApi = () => import("@hono/zod-openapi");

if (process.argv[2] === "sdk-first") {
  await importSdk();
  await importOpenApi();
} else {
  await importOpenApi();
  await importSdk();
}
const { Marquekey } = await importSdk();
const { z } = await importOpenApi();
const { problemSchema } = await import("@marquekey/contracts/problem");
const { activateResponseSchema } = await import("@marquekey/contracts/instance");
const { errorCodeSchema } = await import("@marquekey/contracts/error-entry");
const extended = [problemSchema, activateResponseSchema, errorCodeSchema, z.string()].map(
  (schema) => typeof (schema as unknown as { openapi?: unknown }).openapi,
);

const now = START * 1000;
const server = await startFakeServer(() => now);
try {
  const license = await Marquekey.load({
    product: PRODUCT,
    publicKey: server.publicKey,
    server: server.url,
    storage: Marquekey.memoryStorage(),
    autoRefresh: false,
    clock: () => now,
  });
  await license.activate(LICENSE_KEY);
  console.log(JSON.stringify({ extended, state: license.state }));
} finally {
  await server.close();
}

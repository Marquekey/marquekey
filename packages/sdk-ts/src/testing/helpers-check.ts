import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyActivationRequest } from "@marquekey/format/verify";
import express from "express";
import { Hono } from "hono";
import { devBundle, devPublicKey } from "../dev/index.ts";
import { requireFeature as expressFeature, licenseState as expressState } from "../express/index.ts";
import { requireFeature as honoFeature, licenseState as honoState } from "../hono/index.ts";
import { Marquekey } from "../index.dev-root.ts";
import { writeDevRoot } from "./dev-root.ts";
import { brandingOf, DAY, LICENSE_KEY, PRODUCT, START, startFakeServer } from "./fixtures.ts";

let now = START * 1000;
const server = await startFakeServer(() => now);
const dir = await mkdtemp(join(tmpdir(), "marquekey-helpers-"));
let listening: Server | null = null;
try {
  server.branding = brandingOf();
  const options = {
    product: PRODUCT,
    publicKey: server.publicKey,
    server: server.url,
    storage: Marquekey.memoryStorage(),
    clock: () => now,
    autoRefresh: false,
    upgradeUrl: "https://acme.test/upgrade",
  };
  const license = await Marquekey.load(options);
  await license.activate(LICENSE_KEY);

  const hono = new Hono();
  hono.get("/sso", honoFeature("sso", { license }), (c) => c.text("ok"));
  hono.get("/reports", honoFeature("reports", { license }), (c) => c.text("ok"));
  hono.get("/license", honoState({ license }));

  const app = express();
  app.get("/sso", expressFeature("sso", { license }), (_req, res) => void res.send("ok"));
  app.get("/reports", expressFeature("reports", { license, status: 403 }), (_req, res) => void res.send("ok"));
  app.get("/license", expressState({ license }));
  listening = await new Promise<Server>((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
  const base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;

  const statuses = async () => [
    (await hono.request("/sso")).status,
    (await hono.request("/reports")).status,
    (await fetch(`${base}/sso`)).status,
    (await fetch(`${base}/reports`)).status,
  ];
  const valid = await statuses();
  now += 30 * DAY * 1000;
  const grace = [
    (await hono.request("/sso")).headers.get("Marquekey-License-State"),
    (await fetch(`${base}/sso`)).headers.get("Marquekey-License-State"),
  ];
  now += 14 * DAY * 1000;
  const expired = await statuses();
  const body = (await (await hono.request("/license")).json()) as { state: string };
  const expressBody = (await (await fetch(`${base}/license`)).json()) as { state: string };

  now = START * 1000;
  const rootFile = join(dir, "dev-root.json");
  await writeDevRoot(rootFile);
  const devOptions = { ...options, storage: Marquekey.memoryStorage(), devPublicKey: await devPublicKey({ rootFile }) };
  const developed = await Marquekey.load({ ...devOptions, onWarning: () => {} });
  const request = await developed.offlineRequest("activation", { key: LICENSE_KEY });
  const { fingerprint } = await verifyActivationRequest(request, {
    product: PRODUCT,
    channel: "file",
    now: START,
    mode: "test",
  });
  await developed.installBundle(
    await devBundle({
      product: PRODUCT,
      instance: developed.instance.id,
      rootFile,
      features: ["sso"],
      limits: { seats: 3 },
      request: fingerprint,
      clock: () => now,
    }),
  );
  const otherFile = join(dir, "other.json");
  await writeDevRoot(otherFile);
  const stranger = await Marquekey.load({
    ...options,
    storage: Marquekey.memoryStorage(),
    devPublicKey: await devPublicKey({ rootFile: otherFile }),
    onWarning: () => {},
  });
  const strangerRequest = await stranger.offlineRequest("activation", { key: LICENSE_KEY });
  const strangerFingerprint = (
    await verifyActivationRequest(strangerRequest, { product: PRODUCT, channel: "file", now: START, mode: "test" })
  ).fingerprint;
  const rejected = await stranger
    .installBundle(
      await devBundle({
        product: PRODUCT,
        instance: stranger.instance.id,
        rootFile,
        request: strangerFingerprint,
        clock: () => now,
      }),
    )
    .then(
      () => "accepted",
      (error: { code?: string }) => error.code,
    );
  console.log(
    JSON.stringify([
      valid,
      grace,
      expired,
      body.state,
      expressBody.state,
      developed.state,
      developed.has("sso"),
      developed.limit("seats"),
      developed.details?.mode,
      rejected,
    ]),
  );
} finally {
  listening?.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
}

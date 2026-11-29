import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeRequestQr } from "@marquekey/format/verify";
import { Marquekey } from "../index.ts";
import { brandingOf, LICENSE_KEY, PRODUCT, START, startFakeServer } from "./fixtures.ts";

let now = START * 1000;
const server = await startFakeServer(() => now);
try {
  server.branding = brandingOf({ "sdk.expired": "Renew now" });
  const storage = Marquekey.memoryStorage();
  const options = { product: PRODUCT, publicKey: server.publicKey, server: server.url, storage, clock: () => now };
  const license = await Marquekey.load({ ...options, autoRefresh: false });
  await license.activate(LICENSE_KEY);
  server.changed = true;
  now += 3_600_000;
  await license.refresh();
  const restarted = await Marquekey.load({ ...options, autoRefresh: false });
  const states = [license.state, license.has("sso"), restarted.state, restarted.limit("seats")];
  await license.markRestored();
  const paused: string[] = [license.state, restarted.state];
  await license.refresh().catch((error: { code?: string }) => paused.push(error.code ?? ""));
  await license.confirmTakeover();
  const qr = await license.offlineRequest("refresh", { qr: true });
  const request = await license.offlineRequest("refresh");
  await license.installBundle(await server.answerOffline(request));
  const brandingName = license.branding?.texts["sdk.expired"];
  await license.deactivate();
  const calls = server.calls.map((call) => call.route);
  const qrRoundTrip = (await decodeRequestQr(qr)).split(".").length === 3;
  server.trial = { available: true, days: 14 };
  const trialOptions = { ...options, storage: Marquekey.memoryStorage(), autoRefresh: false };
  const offered = await Marquekey.trialAvailable(trialOptions);
  await server.approveTrial((await Marquekey.trialUrl(trialOptions, { returnUrl: "https://panel.acme.test" })) ?? "");
  const trial = await Marquekey.claimTrial(trialOptions);
  const trialRun = [offered.available, trial.state, trial.details?.term.kind];
  await server.issueActivationCode("AB7K9QZX");
  const codeOptions = { ...options, storage: Marquekey.memoryStorage(), autoRefresh: false };
  const redeemed = await Marquekey.redeemActivationCode(codeOptions, "ab7k-9qzx");
  const redeemedRun = [redeemed.state, redeemed.details?.licenseId];
  await server.publishRelease({ slug: "cli", files: { "bin/acme": "binary" } });
  const update = await redeemed.checkUpdate({ slug: "cli" });
  const to = await mkdtemp(join(tmpdir(), "marquekey-runtime-"));
  await redeemed.download("bin/acme", { to });
  const downloaded = await readFile(join(to, "bin", "acme"), "utf8");
  await rm(to, { recursive: true, force: true });
  const deactivated = await server.answerOffline(await redeemed.offlineRequest("deactivation"));
  const offlineDeactivation = [redeemed.state, deactivated === redeemedRun[1]];
  const keyless = await Marquekey.load({ ...options, publicKey: "", autoRefresh: false });
  const keylessActivation = await keyless.activate(LICENSE_KEY).catch((error: { code?: string }) => error.code);
  console.log(
    JSON.stringify([
      ...states,
      ...paused,
      qr.startsWith("MKQ1:"),
      license.state,
      calls,
      qrRoundTrip,
      ...trialRun,
      brandingName,
      redeemedRun[0],
      ...offlineDeactivation,
      keyless.state,
      keylessActivation,
      update?.version,
      downloaded,
    ]),
  );
} finally {
  await server.close();
}

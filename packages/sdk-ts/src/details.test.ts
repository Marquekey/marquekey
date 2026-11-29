import { describe, expect, test } from "bun:test";
import { memoryStorage } from "./storage.ts";
import { DAY, DOCUMENT_GRACE, DOCUMENT_LIFE, LICENSE_KEY, LICENSE_SUBS, START } from "./testing/fixtures.ts";
import { useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function jktOf(bundle: unknown): string {
  const leaf = String(bundle).split("~")[2] ?? "";
  return (JSON.parse(Buffer.from(leaf.split(".")[1] ?? "", "base64url").toString("utf8")) as { cnf: { jkt: string } })
    .cnf.jkt;
}

describe("license.instance identifies the instance for the license screen and support (F2-35)", () => {
  test("unlicensed, it has the jkt and the epoch, without an activation", async () => {
    const storage = memoryStorage();
    const license = await sdk.load({ storage });
    expect(license.instance).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      epoch: 0,
      activationId: null,
    });
    expect((await sdk.load({ storage })).instance.id).toBe(license.instance.id);
  });

  test("an activation sets its id, the jkt is the one of the document and the epoch follows a restore", async () => {
    const storage = memoryStorage();
    const before = await sdk.load({ storage });
    const license = await sdk.activated(storage);
    const { id, activationId } = license.instance;
    expect(id).toBe(before.instance.id);
    expect(id).toBe(jktOf((await sdk.saved(storage)).bundle));
    expect(activationId).toMatch(/^act_[0-9A-Z]{26}$/);
    await license.refresh();
    expect(license.instance.activationId).toBe(activationId);
    await license.markRestored();
    expect(license.instance).toEqual({ id, epoch: 1, activationId });
  });

  test("deactivate clears the activation and keeps the identity", async () => {
    const license = await sdk.activated();
    const { id } = license.instance;
    await license.deactivate();
    expect(license.instance).toEqual({ id, epoch: 0, activationId: null });
  });

  test("a bundle installed from a file has no activation id", async () => {
    const license = await sdk.load();
    await license.installBundle(
      await sdk.server.answerOffline(await license.offlineRequest("activation", { key: LICENSE_KEY })),
    );
    expect([license.state, license.instance.activationId]).toEqual(["valid", null]);
  });
});

describe("license.details reads the accepted document and certificate without network (F2-35)", () => {
  test("it is null while unlicensed and after a deactivation", async () => {
    const license = await sdk.load();
    expect([license.state, license.details]).toEqual(["unlicensed", null]);
    await license.activate(LICENSE_KEY);
    expect(license.details).not.toBeNull();
    await license.deactivate();
    expect(license.details).toBeNull();
  });

  test("it has the document fields as ISO dates and no customer without cus_name", async () => {
    const license = await sdk.activated();
    expect(license.details).toEqual({
      licenseId: LICENSE_SUBS[LICENSE_KEY],
      plan: "plan_01JB7P9Z3D",
      features: ["sso", "audit"],
      limits: { seats: 25 },
      issuedAt: iso(START),
      expiresAt: iso(START + DOCUMENT_LIFE),
      graceUntil: iso(START + DOCUMENT_LIFE + DOCUMENT_GRACE),
      contractEndsAt: null,
      term: { kind: "subscription", interval: "P1M" },
      customer: null,
      mode: "test",
    });
  });

  test("the customer comes from cus_name and the contract end from cte, also after a reload without a server", async () => {
    const template = sdk.server.licenses.get(LICENSE_KEY);
    sdk.server.licenses.set(LICENSE_KEY, {
      ...template,
      customerName: "Acme Industries",
      contractEndsAt: new Date((START + 90 * DAY) * 1000),
      term: { kind: "perpetual" },
    });
    const storage = memoryStorage();
    await sdk.activated(storage);
    sdk.server.hangs = true;
    const offline = await sdk.load({ storage, server: undefined });
    expect(offline.details).toMatchObject({
      customer: { id: "cus_01JB7R0F1Q", name: "Acme Industries" },
      contractEndsAt: iso(START + 90 * DAY),
      term: { kind: "perpetual" },
    });
  });

  test("details stay while the license is expired and graceUntil is capped by the issuer", async () => {
    const license = await sdk.activated();
    sdk.advance(DOCUMENT_LIFE + DOCUMENT_GRACE);
    expect([license.state, license.details?.licenseId]).toEqual(["expired", LICENSE_SUBS[LICENSE_KEY]]);
    sdk.server.licenses.set(LICENSE_KEY, {
      ...sdk.server.licenses.get(LICENSE_KEY),
      expiresAt: new Date((START + 360 * DAY) * 1000),
      graceSeconds: 100 * DAY,
    });
    const capped = await sdk.activated();
    expect(capped.details?.graceUntil).toBe(iso(START + 365 * DAY + 60 * DAY));
  });
});

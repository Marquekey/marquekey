import assert from "node:assert/strict";
import { test } from "node:test";
import { Marquekey } from "@marquekey/sdk";
import { FakeServer, TestSigner } from "@marquekey/sdk/testing";

const PRODUCT = "prod_consumer";
const KEY = "mk_lic_test_consumer-key-one";

test("activate, refresh and verify offline with the testing kit", async () => {
  const server = await FakeServer.start({
    product: PRODUCT,
    licenses: {
      [KEY]: {
        licenseId: "lic_consumer",
        plan: "plan_pro",
        features: ["sso"],
        limits: { seats: 5 },
        customerName: "Acme Industries",
      },
    },
  });
  const storage = Marquekey.memoryStorage();
  const options = { product: PRODUCT, publicKey: server.publicKey, storage, autoRefresh: false };
  try {
    const license = await Marquekey.load({ ...options, server: server.url });
    assert.equal(license.state, "unlicensed");
    assert.equal(license.details, null);
    await license.activate(KEY);
    assert.equal(license.state, "valid");
    assert.equal(license.has("sso"), true);
    assert.equal(license.limit("seats"), 5);
    assert.match(license.instance.activationId, /^act_/);
    assert.equal(license.details.customer.name, "Acme Industries");
    assert.equal(license.details.plan, "plan_pro");
    server.licenses.set(KEY, { ...server.licenses.get(KEY), features: ["sso", "audit"] });
    server.changed = true;
    await license.refresh();
    assert.equal(license.has("audit"), true);
    assert.deepEqual(license.details.features, ["sso", "audit"]);
  } finally {
    await server.close();
  }
  const offline = await Marquekey.load(options);
  assert.equal(offline.state, "valid");
  assert.equal(offline.details.licenseId, "lic_consumer");
  assert.equal(offline.instance.epoch, 0);
});

test("a document signed in process installs and verifies without a server", async () => {
  const signer = await TestSigner.create({ product: PRODUCT });
  const license = await Marquekey.load({
    product: PRODUCT,
    publicKey: signer.publicKey,
    storage: Marquekey.memoryStorage(),
    autoRefresh: false,
  });
  const expiresAt = new Date(Date.now() + 3 * 86_400_000);
  await license.installBundle(
    await signer.signLicense({ instance: license.instance.id, features: ["reports"], limits: { users: 3 }, expiresAt }),
  );
  assert.equal(license.state, "valid");
  assert.equal(license.has("reports"), true);
  assert.equal(license.details.customer, null);
  assert.equal(license.details.expiresAt, new Date(Math.floor(expiresAt.getTime() / 1000) * 1000).toISOString());
  assert.equal(license.instance.activationId, null);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { problem, reauthSpy, render, withFetch } from "../../infra/testing.tsx";

const { Page } = await import("./kms.page.tsx");
const { kmsKeysQuery } = await import("./kms.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

const KEY = {
  id: "kms_1",
  provider: "pkcs11",
  mldsaKeyRef: "issuer-mldsa",
  ed25519KeyRef: "issuer-ed25519",
  publicKey: "mk_pub_kms_abc",
  purpose: "issuer",
  status: "failing",
  createdAt: "2026-11-01T10:00:00Z",
} as const;

function seeded(status: "enabled" | "locked") {
  return (client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) => {
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [{ capability: "trust.kms", status, tier: "enterprise", scope: "vendor", limitKey: null, limit: null }],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
    client.setQueryData(kmsKeysQuery.queryKey, [KEY]);
  };
}

test("the keys show where they live, what they sign for and their state", () => {
  const html = render(Page, { seed: seeded("enabled") });
  assert.match(html, /issuer-mldsa/);
  assert.match(html, /issuer-ed25519/);
  assert.match(html, /HSM \(PKCS#11\)/);
  assert.match(html, /Failing/);
  assert.match(html, /Add a key/);
});

test("locked, the keys stay visible and adding one is not offered", () => {
  const html = render(Page, { seed: seeded("locked") });
  assert.match(html, /issuer-mldsa/);
  assert.match(html, /keep working/);
  assert.doesNotMatch(html, /Add a key/);
});

test("removing a key asks to confirm it is you and retries when the session is old", async () => {
  const { retireKmsKey } = await import("./kms.queries.ts");
  const reauth = reauthSpy();
  const { calls } = await withFetch([problem(403, "reauth_required"), new Response(null, { status: 204 })], () =>
    retireKmsKey(reauth.withReauth, "kms_1"),
  );
  assert.equal(reauth.state.prompts, 1);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    ["DELETE /v1/kms-keys/kms_1", "DELETE /v1/kms-keys/kms_1"],
  );
});

test("the credentials typed in the new key dialog live in its body, so closing it forgets them", async () => {
  const { NewKmsKeyDialog } = await import("./kms.dialogs.tsx");
  const tree = NewKmsKeyDialog({ open: true, onClose: () => undefined }) as {
    props: { children: { type: unknown } };
  };
  assert.equal(typeof tree.props.children.type, "function");
  assert.equal((tree.props.children.type as { name: string }).name, "KmsKeyForm");
});

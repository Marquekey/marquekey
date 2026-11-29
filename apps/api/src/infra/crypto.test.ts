import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { instanceKek } from "@marquekey/db/instance";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { asc, eq } from "drizzle-orm";
import { KeyEncryptionKeys, SecretBox, SecretUnavailableError } from "./crypto.ts";
import {
  dataKeysNeedingPrevious,
  keyEncryptionKeyOpensData,
  replaceLostDataKey,
  rewrapDataKeys,
} from "./kek-rotation.ts";
import { FIXED_NOW, useHarness } from "./testing.ts";

const harness = useHarness("crypto", []);

const kek = () => randomBytes(32).toString("base64");
const boxOf = (current: string, previous?: string) =>
  new SecretBox(new KeyEncryptionKeys(current, previous), () => FIXED_NOW);

async function vendor() {
  const id = newId("ven_", FIXED_NOW);
  await harness.db.insert(vendors).values({ id, name: "Crypto", slug: id.toLowerCase().replace("_", "-") });
  return { vendorId: id };
}

async function wrappedKeys() {
  const vendorRows = await harness.db
    .select({ wrapped: vendorKek.wrappedDek })
    .from(vendorKek)
    .orderBy(asc(vendorKek.vendorId));
  const instanceRows = await harness.db.select({ wrapped: instanceKek.wrappedDek }).from(instanceKek);
  return [...vendorRows, ...instanceRows].map((row) => row.wrapped);
}

test("a secret is sealed as v2 with the active data key of its vendor and opens again", async () => {
  const box = boxOf(kek());
  const scope = await vendor();
  const sealed = await box.seal(harness.db, scope, "value", "webhooks:wh_1");
  expect(sealed).toMatch(/^v2\.1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  expect(await box.open(harness.db, scope, sealed, "webhooks:wh_1")).toBe("value");
  await box.seal(harness.db, scope, "other", "webhooks:wh_2");
  const keys = await harness.db.select().from(vendorKek).where(eq(vendorKek.vendorId, scope.vendorId));
  expect(keys.map((row) => [row.version, row.status])).toEqual([[1, "active"]]);
  expect(keys[0]?.wrappedDek).toMatch(/^v1\./);
});

test("a secret of one vendor does not open with the data key of another vendor or another AAD", async () => {
  const box = boxOf(kek());
  const first = await vendor();
  const second = await vendor();
  await box.seal(harness.db, second, "warm", "x");
  const sealed = await box.seal(harness.db, first, "value", "webhooks:wh_1");
  await expect(box.open(harness.db, second, sealed, "webhooks:wh_1")).rejects.toThrow();
  await expect(box.open(harness.db, first, sealed, "webhooks:wh_2")).rejects.toThrow();
});

test("a write with a wrong KEK is refused and leaves the data key active and the data readable", async () => {
  const scope = await vendor();
  const right = kek();
  const sealed = await boxOf(right).seal(harness.db, scope, "kept", "roots:kept");
  await expect(boxOf(kek()).seal(harness.db, scope, "x", "roots:x")).rejects.toBeInstanceOf(SecretUnavailableError);
  await expect(boxOf(kek()).open(harness.db, scope, sealed, "roots:kept")).rejects.toBeInstanceOf(
    SecretUnavailableError,
  );
  expect(await boxOf(right).open(harness.db, scope, sealed, "roots:kept")).toBe("kept");
  const keys = await harness.db.select().from(vendorKek).where(eq(vendorKek.vendorId, scope.vendorId));
  expect(keys.map((row) => [row.version, row.status])).toEqual([[1, "active"]]);
});

test("rotation fails on a data key no KEK opens until it is explicitly replaced as lost", async () => {
  await harness.db.delete(vendorKek);
  await harness.db.delete(instanceKek);
  const scope = await vendor();
  const lost = kek();
  const old = await boxOf(lost).seal(harness.db, scope, "old", "roots:old");
  const current = kek();
  const keks = new KeyEncryptionKeys(current);
  expect(await dataKeysNeedingPrevious(harness.db, keks)).toEqual([`vendor_kek:${scope.vendorId}:1`]);
  await expect(rewrapDataKeys(harness.db, keks)).rejects.toThrow();
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(false);
  expect(await replaceLostDataKey(harness.db, new KeyEncryptionKeys(lost), scope, FIXED_NOW)).toBe("opens");
  expect(await replaceLostDataKey(harness.db, keks, scope, FIXED_NOW)).toEqual({ lostVersion: 1, version: 2 });
  expect(await dataKeysNeedingPrevious(harness.db, keks)).toEqual([]);
  expect(await rewrapDataKeys(harness.db, keks)).toEqual({ rewrapped: 1 });
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(true);
  const fresh = await boxOf(current).seal(harness.db, scope, "new", "roots:new");
  expect(fresh).toMatch(/^v2\.2\./);
  await expect(boxOf(current).open(harness.db, scope, old, "roots:old")).rejects.toBeInstanceOf(SecretUnavailableError);
});

test("instance secrets use the data key of the instance", async () => {
  const box = boxOf(kek());
  await harness.db.delete(instanceKek);
  const sealed = await box.seal(harness.db, "instance", "smtp-password", "instance_secrets:smtp");
  expect(await box.open(harness.db, "instance", sealed, "instance_secrets:smtp")).toBe("smtp-password");
  expect((await harness.db.select().from(instanceKek)).map((row) => row.version)).toEqual([1]);
});

test("an envelope with extra segments or an unknown version is rejected", async () => {
  const box = boxOf(kek());
  const scope = await vendor();
  const sealed = await box.seal(harness.db, scope, "value", "aad");
  await expect(box.open(harness.db, scope, `${sealed}.extra`, "aad")).rejects.toThrow("unsupported secret envelope");
  await expect(box.open(harness.db, scope, sealed.replace(/^v2\.1\./, "v2.01."), "aad")).rejects.toThrow(
    "unsupported secret envelope",
  );
  await expect(box.open(harness.db, scope, sealed.replace(/^v2\.1\./, "v2.7."), "aad")).rejects.toThrow(
    "the data key of this secret does not exist",
  );
});

test("kek rotate re-wraps only the data keys: the rows keep their ciphertext and open with the new KEK alone", async () => {
  await harness.db.delete(vendorKek);
  await harness.db.delete(instanceKek);
  const old = kek();
  const fresh = kek();
  const scope = await vendor();
  const sealedVendor = await boxOf(old).seal(harness.db, scope, "webhook-secret", "webhooks:wh_1");
  const sealedInstance = await boxOf(old).seal(harness.db, "instance", "smtp", "instance_secrets:smtp");
  const before = await wrappedKeys();
  const rotating = new KeyEncryptionKeys(fresh, old);
  expect(await dataKeysNeedingPrevious(harness.db, rotating)).toHaveLength(2);
  expect(await boxOf(fresh, old).open(harness.db, scope, sealedVendor, "webhooks:wh_1")).toBe("webhook-secret");

  expect(await rewrapDataKeys(harness.db, rotating)).toEqual({ rewrapped: 2 });

  const after = await wrappedKeys();
  expect(after.every((wrapped, index) => wrapped !== before[index])).toBe(true);
  expect(await dataKeysNeedingPrevious(harness.db, new KeyEncryptionKeys(fresh))).toEqual([]);
  expect(await boxOf(fresh).open(harness.db, scope, sealedVendor, "webhooks:wh_1")).toBe("webhook-secret");
  expect(await boxOf(fresh).open(harness.db, "instance", sealedInstance, "instance_secrets:smtp")).toBe("smtp");
  await expect(boxOf(old).open(harness.db, scope, sealedVendor, "webhooks:wh_1")).rejects.toThrow();

  expect(await rewrapDataKeys(harness.db, rotating)).toEqual({ rewrapped: 2 });
  expect(await boxOf(fresh).open(harness.db, scope, sealedVendor, "webhooks:wh_1")).toBe("webhook-secret");
});

test("a rotation cut in the middle changes nothing and running it again finishes it", async () => {
  await harness.db.delete(vendorKek);
  await harness.db.delete(instanceKek);
  const old = kek();
  const fresh = kek();
  const scopes = [await vendor(), await vendor(), await vendor()];
  const sealed = await Promise.all(scopes.map((scope) => boxOf(old).seal(harness.db, scope, "s", "aad")));
  const [, broken] = scopes;
  const [original] = await harness.db
    .select({ wrapped: vendorKek.wrappedDek })
    .from(vendorKek)
    .where(eq(vendorKek.vendorId, broken?.vendorId ?? ""));
  const unreadable = await new KeyEncryptionKeys(kek()).wrap(new Uint8Array(32), "elsewhere");
  await harness.db
    .update(vendorKek)
    .set({ wrappedDek: unreadable })
    .where(eq(vendorKek.vendorId, broken?.vendorId ?? ""));
  const before = await wrappedKeys();

  await expect(rewrapDataKeys(harness.db, new KeyEncryptionKeys(fresh, old))).rejects.toThrow();
  expect(await wrappedKeys()).toEqual(before);

  await harness.db
    .update(vendorKek)
    .set({ wrappedDek: original?.wrapped ?? "" })
    .where(eq(vendorKek.vendorId, broken?.vendorId ?? ""));
  await rewrapDataKeys(harness.db, new KeyEncryptionKeys(fresh, old));
  for (const [index, scope] of scopes.entries()) {
    expect(await boxOf(fresh).open(harness.db, scope, sealed[index] ?? "", "aad")).toBe("s");
  }
});

test("the readiness check opens the data key of the instance without reading the data keys of the vendors", async () => {
  await harness.db.delete(vendorKek);
  await harness.db.delete(instanceKek);
  const current = kek();
  await boxOf(current).seal(harness.db, "instance", "smtp-password", "instance_secrets:smtp");
  for (let index = 0; index < 3; index += 1) {
    await boxOf(current).seal(harness.db, await vendor(), "value", "webhooks:wh_1");
  }
  const keks = new KeyEncryptionKeys(current);
  const checked = await harness.sql.begin(async (locked) => {
    await locked`lock table vendor_kek in access exclusive mode`;
    const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("blocked on vendor_kek"), 2_000));
    return Promise.race([keyEncryptionKeyOpensData(harness.db, keks), timeout]);
  });
  expect(checked).toBe(true);
});

test("the readiness check falls back to a data key of a vendor when the one of the instance does not open", async () => {
  await harness.db.delete(vendorKek);
  await harness.db.delete(instanceKek);
  const current = kek();
  await boxOf(kek()).seal(harness.db, "instance", "smtp-password", "instance_secrets:smtp");
  const keks = new KeyEncryptionKeys(current);
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(false);
  await boxOf(current).seal(harness.db, await vendor(), "value", "webhooks:wh_1");
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(true);
  await harness.db.delete(instanceKek);
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(true);
  await harness.db.delete(vendorKek);
  expect(await keyEncryptionKeyOpensData(harness.db, keks)).toBe(true);
});

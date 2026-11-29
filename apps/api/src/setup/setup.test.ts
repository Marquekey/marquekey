import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { TestBrowser, useHarness } from "../infra/testing.ts";
import { issueSetupLink } from "./setup.service.ts";

const harness = useHarness("setup");
const logged: string[] = [];
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  logged.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      }),
    );
  }
});

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

const tokenOf = (url: string) => new URL(url).searchParams.get("token") ?? "";

test("the setup creates the first owner as operator of the instance with the vendor, once", async () => {
  expect((await harness.request(null, "GET", "/v1/setup")).json).toEqual({ isRequired: true });
  const link = await issueSetupLink(harness.deps);
  expect(link.url.startsWith("http://localhost/dashboard/setup?token=mk_setup_")).toBe(true);
  const input = {
    token: tokenOf(link.url),
    email: "Owner@Vendor.test",
    name: "Owner",
    password: "a long enough password",
    vendorName: "Vendor Inc",
  };
  const wrong = await harness.request(null, "POST", "/v1/setup", { ...input, token: "mk_setup_wrong" });
  expect(wrong.json).toMatchObject({ code: "invalid_setup_link" });
  const done = await harness.request(null, "POST", "/v1/setup", input);
  expect(done.status).toBe(201);
  expect(done.json).toMatchObject({
    user: { email: "owner@vendor.test" },
    vendor: { name: "Vendor Inc", slug: "vendor-inc" },
  });
  const [owner] = await harness.db.select().from(users).where(eq(users.email, "owner@vendor.test"));
  expect(owner?.isInstanceOperator).toBe(true);
  const [membership] = await harness.db
    .select()
    .from(memberships)
    .where(eq(memberships.userId, owner?.id ?? ""));
  expect(membership?.role).toBe("owner");
  expect(await harness.db.select().from(vendors)).toHaveLength(1);
  const again = await harness.request(null, "POST", "/v1/setup", input);
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "setup_completed" });
  expect((await harness.request(null, "GET", "/v1/setup")).json).toEqual({ isRequired: false });
  await expect(issueSetupLink(harness.deps)).rejects.toMatchObject({ code: "setup_completed" });
  const browser = new TestBrowser(harness.app, "192.0.2.20");
  const signIn = await browser.request("POST", "/v1/auth/sign-in/email", {
    email: input.email,
    password: input.password,
  });
  expect(signIn.status).toBe(200);
  expect((await browser.request("GET", "/v1/users")).json).toMatchObject({ code: "second_factor_required" });
  expect(logged.join("\n")).not.toContain(input.token);
  expect(logged.join("\n")).not.toContain("mk_setup_");
});

test("a setup link expires and a new one replaces the previous", async () => {
  await harness.db.update(users).set({ isInstanceOperator: false });
  const first = await issueSetupLink(harness.deps);
  const second = await issueSetupLink(harness.deps);
  const old = await harness.request(null, "POST", "/v1/setup", {
    token: tokenOf(first.url),
    email: "x@vendor.test",
    name: "X",
    password: "a long enough password",
  });
  expect(old.json).toMatchObject({ code: "invalid_setup_link" });
  harness.clock.advance(25 * 3_600_000);
  const late = await harness.request(null, "POST", "/v1/setup", {
    token: tokenOf(second.url),
    email: "x@vendor.test",
    name: "X",
    password: "a long enough password",
  });
  expect(late.json).toMatchObject({ code: "invalid_setup_link" });
});

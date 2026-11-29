import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtWith, builtWithSchema, externalVendors } from "./built-with.data.ts";

const valid = {
  name: "Acme",
  url: "https://acme.example",
  listingAllowed: true,
  liveSaleConfirmedAt: "2026-12-01",
  source: "contact",
};

const LOGO_DIRECTORY = join(process.cwd(), "public", "built-with");
const LOGO_FILE = "test-logo.svg";

beforeAll(() => {
  mkdirSync(LOGO_DIRECTORY, { recursive: true });
  writeFileSync(join(LOGO_DIRECTORY, LOGO_FILE), "<svg/>");
});

afterAll(() => rmSync(join(LOGO_DIRECTORY, LOGO_FILE), { force: true }));

test("the committed entries pass the schema the build parses", () => {
  expect(builtWithSchema.safeParse(builtWith).success).toBe(true);
});

test("the schema refuses a non-https URL, an impossible date, a missing permission and an unknown source", () => {
  expect(builtWithSchema.safeParse([valid]).success).toBe(true);
  for (const patch of [
    { url: "http://acme.example" },
    { liveSaleConfirmedAt: "2026-02-30" },
    { liveSaleConfirmedAt: "2026-2-3" },
    { listingAllowed: false },
    { source: "email" },
    { name: " " },
    { extra: 1 },
  ]) {
    expect(builtWithSchema.safeParse([{ ...valid, ...patch }]).success).toBe(false);
  }
});

test("a vendor appears once by name and by host, ignoring www and case", () => {
  const other = { ...valid, name: "Other", url: "https://www.acme.example/about" };
  expect(builtWithSchema.safeParse([valid, other]).success).toBe(false);
  expect(builtWithSchema.safeParse([valid, { ...valid, name: "ACME", url: "https://other.example" }]).success).toBe(
    false,
  );
  expect(builtWithSchema.safeParse([valid, { ...valid, name: "Other", url: "https://other.example" }]).success).toBe(
    true,
  );
});

test("own products never count as external vendors", () => {
  const own = { ...valid, source: "own", ownProduct: true };
  expect(externalVendors([own as never])).toEqual([]);
  expect(externalVendors([own as never, valid as never])).toHaveLength(1);
});

test("a logo must exist in public/built-with, an external vendor needs its live sale date and ownProduct goes with source own", () => {
  const logo = { light: `/built-with/${LOGO_FILE}`, width: 44, height: 44 };
  expect(builtWithSchema.safeParse([{ ...valid, logo }]).success).toBe(true);
  expect(builtWithSchema.safeParse([{ ...valid, logo: { ...logo, light: "/built-with/missing.png" } }]).success).toBe(
    false,
  );
  expect(builtWithSchema.safeParse([{ ...valid, logo: { ...logo, light: "/favicon.ico" } }]).success).toBe(false);
  const { liveSaleConfirmedAt: _date, ...withoutDate } = valid;
  expect(builtWithSchema.safeParse([withoutDate]).success).toBe(false);
  expect(builtWithSchema.safeParse([{ ...withoutDate, ownProduct: true, source: "own" }]).success).toBe(true);
  expect(builtWithSchema.safeParse([{ ...withoutDate, ownProduct: true }]).success).toBe(false);
});

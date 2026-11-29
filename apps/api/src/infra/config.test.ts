import { expect, test } from "bun:test";
import { loadConfig } from "./config.ts";

const VALID = {
  DATABASE_URL: "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey",
  MARQUEKEY_KEK: Buffer.alloc(32, 1).toString("base64"),
  MARQUEKEY_SESSION_SECRET: "s".repeat(32),
  MARQUEKEY_STORE_SECRET: "t".repeat(32),
  MARQUEKEY_PUBLIC_URL: "https://licenses.example.com/",
};

test("a complete environment loads, with the public URL without its trailing slash", () => {
  const config = loadConfig(VALID);
  expect(config.MARQUEKEY_PUBLIC_URL).toBe("https://licenses.example.com");
  expect(config.PORT).toBe(4100);
});

test("the server does not start when a secret is missing", () => {
  for (const name of ["MARQUEKEY_KEK", "MARQUEKEY_SESSION_SECRET", "MARQUEKEY_STORE_SECRET", "DATABASE_URL"] as const) {
    expect(() => loadConfig({ ...VALID, [name]: undefined })).toThrow(name);
  }
});

test("DATABASE_URL takes one host or several, and anything else stops the server", () => {
  const several = "postgres://marquekey:s3cret@db-a:5432,db-b:5433/marquekey?target_session_attrs=read-write";
  expect(loadConfig({ ...VALID, DATABASE_URL: several }).DATABASE_URL).toBe(several);
  expect(loadConfig({ ...VALID, DATABASE_MIGRATION_URL: several }).DATABASE_MIGRATION_URL).toBe(several);
  expect(() => loadConfig({ ...VALID, DATABASE_URL: "not a url" })).toThrow("DATABASE_URL");
  expect(() => loadConfig({ ...VALID, DATABASE_URL: "" })).toThrow("DATABASE_URL");
});

test("two equal secrets are rejected", () => {
  expect(() => loadConfig({ ...VALID, MARQUEKEY_STORE_SECRET: VALID.MARQUEKEY_SESSION_SECRET })).toThrow("must differ");
  expect(() => loadConfig({ ...VALID, MARQUEKEY_KEK_PREVIOUS: VALID.MARQUEKEY_KEK })).toThrow("must differ");
});

test("the public URL is https, except plain http toward localhost", () => {
  expect(() => loadConfig({ ...VALID, MARQUEKEY_PUBLIC_URL: "http://licenses.example.com" })).toThrow();
  expect(() => loadConfig({ ...VALID, MARQUEKEY_PUBLIC_URL: "https://licenses.example.com/path" })).toThrow();
  expect(loadConfig({ ...VALID, MARQUEKEY_PUBLIC_URL: "http://localhost:4100" }).MARQUEKEY_PUBLIC_URL).toBe(
    "http://localhost:4100",
  );
});

test("the public URL follows the src grammar of the signed documents, or the server does not start", () => {
  for (const url of [
    "https://Licenses.Example.com",
    "https://licenses.example.com.",
    "https://my_host.example.com",
    "https://licenses.\u00f1and\u00fa.com",
    "https://user@licenses.example.com",
    "https://licenses.example.com:080",
  ]) {
    expect(() => loadConfig({ ...VALID, MARQUEKEY_PUBLIC_URL: url })).toThrow("MARQUEKEY_PUBLIC_URL");
  }
  expect(loadConfig({ ...VALID, MARQUEKEY_PUBLIC_URL: "https://licenses.example.com:8443" }).MARQUEKEY_PUBLIC_URL).toBe(
    "https://licenses.example.com:8443",
  );
});

test("the internal port is a TCP port like PORT, or the server does not start", () => {
  expect(loadConfig({ ...VALID, MARQUEKEY_INTERNAL_PORT: "4101" }).MARQUEKEY_INTERNAL_PORT).toBe(4101);
  expect(loadConfig({ ...VALID, MARQUEKEY_INTERNAL_PORT: "" }).MARQUEKEY_INTERNAL_PORT).toBeUndefined();
  for (const port of ["70000", "65536", "0", "41a"]) {
    expect(() => loadConfig({ ...VALID, MARQUEKEY_INTERNAL_PORT: port })).toThrow("MARQUEKEY_INTERNAL_PORT");
  }
});

import { firstHostUrl } from "@marquekey/db/client";
import { isSourceUrl } from "@marquekey/format/schemas";
import { z } from "zod";

const base64Key32 = z.string().refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes in base64");

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const blankIsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

const databaseUrl = z.string().refine((value) => URL.canParse(firstHostUrl(value)), "Invalid URL");

const schema = z.object({
  DATABASE_URL: databaseUrl,
  DATABASE_MIGRATION_URL: blankIsUnset(databaseUrl),
  MARQUEKEY_KEK: base64Key32,
  MARQUEKEY_KEK_PREVIOUS: blankIsUnset(base64Key32),
  MARQUEKEY_SESSION_SECRET: z.string().min(32),
  MARQUEKEY_STORE_SECRET: z.string().min(32),
  MARQUEKEY_PUBLIC_URL: z
    .string()
    .url()
    .refine((v) => {
      const url = new URL(v);
      const isHttps = url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
      return isHttps && url.pathname === "/" && !url.search && !url.hash;
    }, "must be an https origin without a path, query or fragment (http only for localhost)")
    .transform((v) => v.replace(/\/+$/, ""))
    .refine(isSourceUrl, "must be a lowercase ASCII host name with an optional port, as the signed documents need it"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  MARQUEKEY_INTERNAL_PORT: blankIsUnset(z.coerce.number().int().min(1).max(65535)),
  MARQUEKEY_PKCS11_MODULE: blankIsUnset(z.string().startsWith("/")),
  MARQUEKEY_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
    .default("0.0.0-dev"),
});

export const INSTALLER_ENVIRONMENT = [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "POSTGRES_PASSWORD",
  "MARQUEKEY_KEK",
  "MARQUEKEY_KEK_PREVIOUS",
  "MARQUEKEY_SESSION_SECRET",
  "MARQUEKEY_STORE_SECRET",
  "MARQUEKEY_PUBLIC_URL",
  "MARQUEKEY_TLS_ASK_SECRET",
] as const;

export type Config = z.infer<typeof schema> & { environment: Readonly<Record<string, string>> };

const SECRETS = [
  "MARQUEKEY_KEK",
  "MARQUEKEY_KEK_PREVIOUS",
  "MARQUEKEY_SESSION_SECRET",
  "MARQUEKEY_STORE_SECRET",
] as const;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid configuration: ${issues}`);
  }
  const present = SECRETS.filter((name) => parsed.data[name] !== undefined);
  for (const [index, name] of present.entries()) {
    const twin = present.slice(index + 1).find((other) => parsed.data[other] === parsed.data[name]);
    if (twin) {
      throw new Error(`invalid configuration: ${name} and ${twin} must differ`);
    }
  }
  const environment = Object.fromEntries(
    INSTALLER_ENVIRONMENT.flatMap((name) => {
      const value = env[name];
      return value ? [[name, value]] : [];
    }),
  );
  return { ...parsed.data, environment };
}

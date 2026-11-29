import { decodePublicKey, encodePublicKey, generateSigningKey, publicKeyFromJwk } from "@marquekey/format/sign";
import { assertMldsaRuntime, FORMAT_LIMITS, INSTANCE_TARGET_ANCHOR, isSourceUrl } from "@marquekey/format/verify";
import { contracts, memoized } from "./contracts.ts";
import type { VerifierSetup } from "./document.ts";
import { invalidConfig, runtimeWithoutMldsa } from "./errors.ts";
import type { CatalogSchema, LicenseStorage, LoadOptions } from "./types.ts";
import type { OnWarning } from "./warnings.ts";

const DEFAULT_TIMEOUT_MS = 5_000;

export interface Config extends VerifierSetup {
  storage?: LicenseStorage;
  catalog?: CatalogSchema;
  server?: string;
  upgradeUrl?: string;
  autoRefresh: boolean;
  clock: () => number;
  onWarning?: OnWarning;
  timeoutMs: number;
  locale?: string;
  version?: string;
  devRootIgnored: boolean;
}

export function isServerUrl(url: string): boolean {
  return isSourceUrl(url) && !`${url}/`.includes(INSTANCE_TARGET_ANCHOR);
}

function isFunction<T>(value: unknown): value is T {
  return typeof value === "function";
}

function isStorage(value: unknown): value is LicenseStorage {
  return (
    typeof value === "object" &&
    value !== null &&
    isFunction((value as LicenseStorage).read) &&
    isFunction((value as LicenseStorage).write)
  );
}

export const serverUrlSchema = memoized(() =>
  contracts()
    .z.string()
    .transform((url) => url.replace(/\/+$/, ""))
    .refine(isServerUrl),
);

const optionsSchema = memoized(() => {
  const { z, issuerIdSchema } = contracts();
  return z.object({
    product: z.string().min(1),
    publicKey: z.union([z.string(), z.array(z.string()).max(FORMAT_LIMITS.roots)]),
    devPublicKey: z.string().optional(),
    catalog: z
      .object({ msv: z.number().int().positive().optional(), metadataSchema: z.unknown().optional() })
      .optional(),
    server: serverUrlSchema().optional(),
    storage: z.custom<LicenseStorage>(isStorage).optional(),
    upgradeUrl: z.string().optional(),
    autoRefresh: z.boolean().optional(),
    clock: z.custom<() => number>(isFunction).optional(),
    revokedIssuers: z.array(z.string().refine((kid) => issuerIdSchema.safeParse(kid).success)).optional(),
    onWarning: z.custom<OnWarning>(isFunction).optional(),
    timeoutMs: z.number().int().positive().optional(),
    locale: z.string().min(2).max(35).optional(),
    version: contracts().instanceVersionSchema.optional(),
  });
});

function modeOf(publicKey: string, field: string) {
  try {
    return decodePublicKey(publicKey).mode;
  } catch {
    throw invalidConfig(field);
  }
}

export function serverUrlOf(value: unknown, field: string): string {
  const parsed = serverUrlSchema().safeParse(value);
  if (!parsed.success) {
    throw invalidConfig(field);
  }
  return parsed.data;
}

async function placeholderRoot(): Promise<string> {
  const { publicKey } = await generateSigningKey();
  return encodePublicKey("test", publicKeyFromJwk({ kty: "AKP", alg: "mldsa65-ed25519", pub: publicKey }));
}

export async function assertRuntime(): Promise<void> {
  await assertMldsaRuntime().catch(() => {
    throw runtimeWithoutMldsa();
  });
}

export async function configOf(options: LoadOptions, devRootAllowed: boolean): Promise<Config> {
  await assertRuntime();
  const parsed = optionsSchema().safeParse(options);
  if (!parsed.success) {
    throw invalidConfig(String(parsed.error.issues[0]?.path[0] ?? "options"));
  }
  const { publicKey, devPublicKey, revokedIssuers, autoRefresh, clock, timeoutMs, version, ...rest } = parsed.data;
  const roots = (typeof publicKey === "string" ? [publicKey] : publicKey).filter((root) => root !== "");
  const modes = new Set(roots.map((root) => modeOf(root, "publicKey")));
  const [mode = "test"] = modes;
  if (modes.size > 1 || (mode !== "test" && mode !== "live")) {
    throw invalidConfig("publicKey");
  }
  const acceptsDevRoot = devPublicKey !== undefined && devRootAllowed;
  if (acceptsDevRoot && modeOf(devPublicKey, "devPublicKey") !== "dev") {
    throw invalidConfig("devPublicKey");
  }
  return {
    ...rest,
    roots: acceptsDevRoot && roots.length === 0 ? [await placeholderRoot()] : roots,
    mode,
    ...(acceptsDevRoot ? { devRoot: devPublicKey } : {}),
    ...(version ? { version } : {}),
    revokedIssuers: revokedIssuers ?? [],
    autoRefresh: autoRefresh ?? true,
    clock: clock ?? Date.now,
    timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
    devRootIgnored: devPublicKey !== undefined && !devRootAllowed,
  };
}

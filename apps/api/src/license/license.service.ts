import { INSTANCE_ROW_ID, type InstanceLicenseState, instanceLicense } from "@marquekey/db/instance";
import { LICENSE_TYP, licenseClaimsSchema } from "@marquekey/format/schemas";
import { parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { fromNumericDate } from "@marquekey/platform/time";
import { type License, Marquekey, MarquekeyError } from "@marquekey/sdk";
import { eq } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { type DatabaseStorage, databaseStorage, storedVersion } from "./license.storage.ts";
import { MARQUEKEY_PRODUCT, MARQUEKEY_PUBLIC_KEYS, MARQUEKEY_UPGRADE_URL } from "./marquekey.keys.ts";

export type LicenseDeps = Pick<Deps, "db" | "secrets" | "now" | "log" | "marquekeyPublicKeys">;

interface Loaded {
  storage: DatabaseStorage;
  license: License;
}

const loaded = new WeakMap<LicenseDeps, Promise<Loaded>>();

export function marquekeyPublicKeysOf(deps: Pick<Deps, "marquekeyPublicKeys">): readonly string[] {
  return deps.marquekeyPublicKeys ?? MARQUEKEY_PUBLIC_KEYS;
}

export function isPoc(deps: Pick<Deps, "marquekeyPublicKeys">): boolean {
  return marquekeyPublicKeysOf(deps).length === 0;
}

export const upgradeUrl = MARQUEKEY_UPGRADE_URL;

async function open(deps: LicenseDeps): Promise<Loaded> {
  const storage = databaseStorage(deps);
  const license = await Marquekey.load({
    product: MARQUEKEY_PRODUCT,
    publicKey: [...marquekeyPublicKeysOf(deps)],
    storage,
    upgradeUrl: MARQUEKEY_UPGRADE_URL,
    autoRefresh: false,
    clock: () => deps.now().getTime(),
    onWarning: (warning) => deps.log("license.warning", { code: warning.code }),
  });
  return { storage, license };
}

async function loadedLicense(deps: LicenseDeps): Promise<Loaded> {
  const cached = loaded.get(deps);
  if (cached) {
    const current = await cached.catch(() => null);
    if (current && current.storage.lastVersion === (await storedVersion(deps.db))) {
      return current;
    }
    current?.license.close();
  }
  const next = open(deps);
  loaded.set(deps, next);
  next.catch(() => loaded.delete(deps));
  return next;
}

export async function currentLicense(deps: LicenseDeps): Promise<License | null> {
  if (isPoc(deps) || (await storedVersion(deps.db)) === null) {
    return null;
  }
  return (await loadedLicense(deps)).license;
}

export function stateOf(license: License | null): Exclude<InstanceLicenseState, "poc"> {
  if (license === null) {
    return "unlicensed";
  }
  return license.state === "paused" ? "valid" : license.state;
}

export async function instanceLicenseState(deps: LicenseDeps): Promise<InstanceLicenseState> {
  return isPoc(deps) ? "poc" : stateOf(await currentLicense(deps));
}

async function savedBundle(storage: DatabaseStorage): Promise<string | null> {
  const stored = await storage.read();
  const { bundle } = JSON.parse(stored?.data ?? "{}") as { bundle?: unknown };
  return typeof bundle === "string" ? bundle : null;
}

function claimsOf(bundle: string) {
  const { leaf } = parseBundle(bundle, LICENSE_TYP);
  return licenseClaimsSchema.parse(parseCompactJws(leaf, LICENSE_TYP).payload);
}

function documentOf(bundle: string | null) {
  if (bundle === null) {
    return null;
  }
  const claims = claimsOf(bundle);
  return {
    id: claims.sub,
    plan: claims.plan ?? null,
    customer: claims.cus ?? null,
    issuedAt: fromNumericDate(claims.iat).toISOString(),
    expiresAt: fromNumericDate(claims.exp).toISOString(),
    graceUntil: fromNumericDate(claims.exp + claims.grace).toISOString(),
    features: [...claims.features],
    limits: { ...claims.limits },
  };
}

export type LicenseDocument = NonNullable<ReturnType<typeof documentOf>>;

export interface LicenseStatus {
  state: InstanceLicenseState;
  reason: string | null;
  serverStatus: string | null;
  license: LicenseDocument | null;
  upgradeUrl: string;
}

export async function licenseStatus(deps: LicenseDeps): Promise<LicenseStatus> {
  if (isPoc(deps)) {
    return { state: "poc", reason: null, serverStatus: null, license: null, upgradeUrl };
  }
  const license = await currentLicense(deps);
  const cached = license ? await loaded.get(deps) : undefined;
  const bundle = cached ? await savedBundle(cached.storage) : null;
  return {
    state: stateOf(license),
    reason: license?.reason ?? null,
    serverStatus: license?.serverStatus ?? null,
    license: license?.state === "unlicensed" ? null : documentOf(bundle),
    upgradeUrl,
  };
}

function assertLicensable(deps: LicenseDeps) {
  if (isPoc(deps)) {
    throw new AppError(
      "marquekey_license_not_required",
      defineMessage("This build of Marquekey has no license key: every capability is already on"),
    );
  }
}

function licenseFailure(error: unknown): unknown {
  if (!(error instanceof MarquekeyError)) {
    return error;
  }
  if (error.code === "network_error" || (error.status ?? 0) >= 500 || error.status === 429) {
    return new AppError(
      "marquekey_license_unreachable",
      defineMessage("The license server of Marquekey did not answer"),
      {},
      { reason: error.code },
    );
  }
  return new AppError(
    "marquekey_license_rejected",
    defineMessage("The license of Marquekey was rejected: {reason}"),
    { reason: error.code },
    { reason: error.code },
  );
}

async function recordState(deps: LicenseDeps, storage: DatabaseStorage, license: License) {
  await deps.db
    .update(instanceLicense)
    .set({ state: stateOf(license), bundle: await savedBundle(storage), updatedAt: deps.now() })
    .where(eq(instanceLicense.id, INSTANCE_ROW_ID));
}

async function operate(deps: LicenseDeps, run: (license: License) => Promise<unknown>): Promise<Loaded> {
  assertLicensable(deps);
  const current = await loadedLicense(deps);
  try {
    await run(current.license);
  } catch (error) {
    throw licenseFailure(error);
  } finally {
    await recordState(deps, current.storage, current.license);
  }
  return current;
}

async function recordActivation(deps: LicenseDeps, actor: Actor, via: "online" | "offline", loaded: Loaded) {
  const document = documentOf(await savedBundle(loaded.storage));
  await deps.db.transaction((tx) =>
    recordInstanceEvent(tx, actor, "instance_license.activated", deps.now(), {
      via,
      licenseId: document?.id ?? "",
    }),
  );
}

export async function activateLicense(deps: LicenseDeps, actor: Actor, input: { licenseKey: string }) {
  const server = await instanceSetting(deps.db, "license.serverUrl");
  const done = await operate(deps, async (license) => {
    await license.setServer(server);
    await license.activate(input.licenseKey);
  });
  await recordActivation(deps, actor, "online", done);
  return licenseStatus(deps);
}

export async function installLicense(deps: LicenseDeps, actor: Actor, input: { bundle: string }) {
  const done = await operate(deps, (license) => license.installBundle(input.bundle));
  await recordActivation(deps, actor, "offline", done);
  return licenseStatus(deps);
}

export async function createOfflineRequest(deps: LicenseDeps, input: { licenseKey?: string }) {
  const kind: "refresh" | "activation" = input.licenseKey === undefined ? "refresh" : "activation";
  let request = "";
  await operate(deps, async (license) => {
    request = await license.offlineRequest(kind, input.licenseKey === undefined ? {} : { key: input.licenseKey });
  });
  return { kind, request };
}

export async function refreshLicense(deps: LicenseDeps, reason: "manual" | "job") {
  await operate(deps, (license) => license.refresh({ reason }));
  return licenseStatus(deps);
}

export async function deactivateLicense(deps: LicenseDeps, actor: Actor) {
  await operate(deps, (license) => license.deactivate());
  await deps.db.transaction((tx) => recordInstanceEvent(tx, actor, "instance_license.deactivated", deps.now()));
  return licenseStatus(deps);
}

export async function refreshOnSchedule(deps: LicenseDeps) {
  if (isPoc(deps) || (await currentLicense(deps)) === null) {
    return;
  }
  await refreshLicense(deps, "job").catch((error: unknown) =>
    deps.log("license.refresh_failed", { error: error instanceof AppError ? error.code : String(error) }),
  );
}

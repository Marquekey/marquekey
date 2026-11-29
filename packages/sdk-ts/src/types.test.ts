import { describe, expect, expectTypeOf, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerStatus as WireServerStatus } from "@marquekey/contracts/enums";
import type { SdkVerifierCode, VerifierState } from "@marquekey/format/verifier-errors";
import { z } from "zod";
import type {
  CatalogTypes,
  FeatureNotLicensedError,
  InvalidDocumentCause,
  License,
  LicenseDetails,
  LicenseInstance,
  LicenseState,
  LicenseStorage,
  LoadOptions,
  MarquekeyError,
  MarquekeySdk,
  SdkErrorCode,
  ServerStatus,
} from "./index.ts";

type AcmeCatalog = {
  feature: "sso" | "audit";
  limit: "seats" | "sso.users";
  metadata: { regions: ("us" | "eu")[] };
};

declare const sdk: MarquekeySdk;
type AcmeLicense = Awaited<ReturnType<typeof sdk.load<AcmeCatalog>>>;
type UntypedLicense = Awaited<ReturnType<typeof sdk.load>>;

describe("the public surface of the TS SDK is frozen (contratos 11)", () => {
  test("License exposes exactly the members of the contract", () => {
    expectTypeOf<keyof License>().toEqualTypeOf<
      | "state"
      | "reason"
      | "serverStatus"
      | "serverReason"
      | "metadata"
      | "instance"
      | "details"
      | "branding"
      | "has"
      | "limit"
      | "require"
      | "upgradeUrl"
      | "onChange"
      | "refresh"
      | "reload"
      | "markRestored"
      | "confirmTakeover"
      | "setServer"
      | "activate"
      | "deactivate"
      | "reportUsage"
      | "offlineRequest"
      | "installBundle"
      | "borrow"
      | "release"
      | "checkUpdate"
      | "download"
      | "close"
    >();
  });

  test("the Marquekey entry point exposes exactly its functions", () => {
    expectTypeOf<keyof MarquekeySdk>().toEqualTypeOf<
      | "load"
      | "fileStorage"
      | "memoryStorage"
      | "trialAvailable"
      | "trialUrl"
      | "claimTrial"
      | "redeemActivationCode"
      | "verifyBrand"
    >();
  });

  test("redeemActivationCode takes the options and the code and returns the typed license (03 5.10)", () => {
    expectTypeOf<Parameters<MarquekeySdk["redeemActivationCode"]>>().toEqualTypeOf<[LoadOptions, string]>();
    expectTypeOf<ReturnType<typeof sdk.redeemActivationCode<AcmeCatalog>>>().toEqualTypeOf<Promise<AcmeLicense>>();
  });

  test("load options and the storage adapter keep their shape", () => {
    expectTypeOf<keyof LoadOptions>().toEqualTypeOf<
      | "product"
      | "publicKey"
      | "devPublicKey"
      | "server"
      | "storage"
      | "upgradeUrl"
      | "autoRefresh"
      | "clock"
      | "revokedIssuers"
      | "onWarning"
      | "timeoutMs"
      | "locale"
      | "version"
      | "catalog"
    >();
    expectTypeOf<LoadOptions["publicKey"]>().toEqualTypeOf<string | string[]>();
    expectTypeOf<LoadOptions["version"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<LoadOptions["product"]>().toEqualTypeOf<string>();
    expectTypeOf<keyof LicenseStorage>().toEqualTypeOf<"read" | "write" | "compareAndSet" | "subscribe">();
  });

  test("instance and details are read only and keep their shape (F2-35)", () => {
    expectTypeOf<License["instance"]>().toEqualTypeOf<LicenseInstance>();
    expectTypeOf<License["details"]>().toEqualTypeOf<LicenseDetails | null>();
    expectTypeOf<LicenseInstance>().toEqualTypeOf<{
      readonly id: string;
      readonly epoch: number;
      readonly activationId: string | null;
    }>();
    expectTypeOf<keyof LicenseDetails>().toEqualTypeOf<
      | "licenseId"
      | "plan"
      | "features"
      | "limits"
      | "issuedAt"
      | "expiresAt"
      | "graceUntil"
      | "contractEndsAt"
      | "term"
      | "customer"
      | "mode"
    >();
    expectTypeOf<LicenseDetails["customer"]>().toEqualTypeOf<{ readonly id: string; readonly name: string } | null>();
    expectTypeOf<LicenseDetails["contractEndsAt"]>().toEqualTypeOf<string | null>();
    expectTypeOf<LicenseDetails["mode"]>().toEqualTypeOf<"test" | "live" | "dev">();
  });

  test("states and server statuses match the wire and the verifier", () => {
    expectTypeOf<ServerStatus>().toEqualTypeOf<WireServerStatus>();
    expectTypeOf<VerifierState["result"]>().toExtend<LicenseState>();
    expectTypeOf<UntypedLicense["serverStatus"]>().toEqualTypeOf<ServerStatus | null>();
  });
});

describe("Marquekey.load<Catalog>() types has, limit and metadata from the codegen (02 5.10)", () => {
  test("with a catalog, only its features and limits compile", () => {
    expectTypeOf<AcmeLicense>().toEqualTypeOf<License<AcmeCatalog>>();
    expectTypeOf<Parameters<AcmeLicense["has"]>[0]>().toEqualTypeOf<"sso" | "audit">();
    expectTypeOf<Parameters<AcmeLicense["require"]>[0]>().toEqualTypeOf<"sso" | "audit">();
    expectTypeOf<Parameters<AcmeLicense["limit"]>[0]>().toEqualTypeOf<"seats" | "sso.users">();
    expectTypeOf<"ssso">().not.toExtend<Parameters<AcmeLicense["has"]>[0]>();
    expectTypeOf<AcmeLicense["metadata"]>().toEqualTypeOf<{ regions: ("us" | "eu")[] }>();
    expectTypeOf<Parameters<Parameters<AcmeLicense["onChange"]>[0]>[0]>().toEqualTypeOf<AcmeLicense>();
    expectTypeOf<FeatureNotLicensedError<AcmeCatalog>["feature"]>().toEqualTypeOf<"sso" | "audit">();
  });

  test("without a catalog, features and limits are strings and metadata is unknown", () => {
    expectTypeOf<UntypedLicense>().toEqualTypeOf<License<CatalogTypes>>();
    expectTypeOf<Parameters<UntypedLicense["has"]>[0]>().toEqualTypeOf<string>();
    expectTypeOf<ReturnType<UntypedLicense["limit"]>>().toEqualTypeOf<number>();
    expectTypeOf<UntypedLicense["metadata"]>().toEqualTypeOf<unknown>();
  });
});

describe("SDK errors carry a code of the catalog (contratos 5; F 4.12)", () => {
  test("SDK error codes are the catalog codes without the server status messages", () => {
    expectTypeOf<"takeover_rate_limited" | "dev_root_ignored">().toExtend<SdkErrorCode>();
    expectTypeOf<"server_status.revoked">().not.toExtend<SdkErrorCode>();
    expectTypeOf<"trial_pending">().not.toExtend<SdkErrorCode>();
  });

  test("an API code is propagated as is with its status", () => {
    expectTypeOf<"trial_pending">().toExtend<MarquekeyError["code"]>();
    expectTypeOf<MarquekeyError["status"]>().toEqualTypeOf<number | undefined>();
  });

  test("every verifier code the SDK maps to is an SDK error code", () => {
    expectTypeOf<SdkVerifierCode>().toExtend<SdkErrorCode>();
    expectTypeOf<FeatureNotLicensedError["code"]>().toEqualTypeOf<"feature_not_licensed">();
  });

  test("invalid_document causes are the verifier codes that map to it; request_mismatch is a cause of instance_mismatch", () => {
    expectTypeOf<"stale_document" | "bad_signature">().toExtend<InvalidDocumentCause>();
    expectTypeOf<"request_mismatch">().not.toExtend<InvalidDocumentCause>();
    expectTypeOf<"wrong_audience">().not.toExtend<InvalidDocumentCause>();
    expectTypeOf<"mode_mismatch">().not.toExtend<InvalidDocumentCause>();
  });
});

test("the workspace package is never published itself: pack-sdk publishes the built copy", async () => {
  const root = JSON.parse(await readFile(join(import.meta.dir, "../../../package.json"), "utf8")) as {
    version: string;
  };
  const manifest = z
    .object({ private: z.literal(true), publishConfig: z.never().optional(), version: z.literal(root.version) })
    .safeParse(JSON.parse(await readFile(join(import.meta.dir, "../package.json"), "utf8")));
  expect(manifest.success).toBe(true);
});

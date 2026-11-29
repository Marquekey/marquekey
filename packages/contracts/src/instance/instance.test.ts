import { describe, expect, expectTypeOf, test } from "bun:test";
import type { z } from "zod";
import { REFRESH_REASONS } from "../enums.ts";
import {
  activateBodySchema,
  activateResponseSchema,
  activationLinkRedeemBodySchema,
  artifactDownloadParamsSchema,
  artifactDownloadResponseSchema,
  artifactsLatestQuerySchema,
  artifactsQuerySchema,
  artifactsResponseSchema,
  challengeResponseSchema,
  deactivateBodySchema,
  deactivateResponseSchema,
  heartbeatBodySchema,
  heartbeatResponseSchema,
  leaseReleaseResponseSchema,
  leaseRequestSchema,
  leaseResponseSchema,
  type RefreshResponse,
  refreshBodySchema,
  refreshReasonOrOpaqueSchema,
  refreshResponseSchema,
  revocationsQuerySchema,
  trialClaimBodySchema,
  trialRequestBodySchema,
  trialRequestCreatedSchema,
} from "./index.ts";

const ULID = "01JB7Q2M4X8Z3D5F6G7H9JKMNP";
const NOW = "2026-10-28T12:00:00Z";
const JWS = "eyJhbGciOiJFZERTQSJ9.e30.c2ln";
const BUNDLE = `mkb1~${JWS}~${JWS}`;
const SHA256 = "ab".repeat(32);

const ACTIVATE_RESPONSE = { activationId: `act_${ULID}`, bundle: BUNDLE, renewAfter: NOW, serverTime: NOW };
const REFRESH_RESPONSE = {
  serverStatus: "revoked",
  reason: "superseded",
  changed: false,
  renewAfter: NOW,
  serverTime: NOW,
  serverEpoch: 3,
  revocation: JWS,
};
const HEARTBEAT_RESPONSE = { serverStatus: "active", changed: true, renewAfter: NOW, serverTime: NOW };
const ARTIFACT_RELEASE = {
  manifest: BUNDLE,
  files: [{ fileId: `arf_${ULID}`, path: "app-linux-amd64.tar.gz", platform: "linux-amd64", size: 10, sha256: SHA256 }],
};
const LEASE_RESPONSE = { leaseId: `lea_${ULID}`, bundle: BUNDLE, expiresAt: NOW, renewAfter: NOW, serverTime: NOW };

const BODIES: [string, z.ZodType, Record<string, unknown>][] = [
  ["activate body", activateBodySchema, { request: JWS }],
  ["activate response", activateResponseSchema, ACTIVATE_RESPONSE],
  ["refresh body", refreshBodySchema, { version: "1.4.2", usage: { seats: 3 }, labels: { profile: "edge" } }],
  ["refresh response", refreshResponseSchema, { ...REFRESH_RESPONSE, bundle: BUNDLE }],
  ["heartbeat body", heartbeatBodySchema, { version: "1.4.2", usage: { seats: 3 } }],
  ["heartbeat response", heartbeatResponseSchema, HEARTBEAT_RESPONSE],
  ["deactivate body", deactivateBodySchema, { request: JWS }],
  ["deactivate response", deactivateResponseSchema, { deactivatedAt: NOW }],
  ["challenge response", challengeResponseSchema, { nonce: "Zb3xYq9TqzD0vH2kq7L1mA", serverTime: NOW, expiresIn: 300 }],
  ["revocations query", revocationsQuerySchema, { aud: `prod_${ULID}`, mod: "live" }],
  ["trial claim body", trialClaimBodySchema, { claim: JWS }],
  ["trial request body", trialRequestBodySchema, { request: JWS, mode: "test" }],
  ["trial request created", trialRequestCreatedSchema, { url: "https://store.acme.test/prod/trial#id=trq_x" }],
  ["activation link body", activationLinkRedeemBodySchema, { request: JWS }],
  ["lease request", leaseRequestSchema, { seconds: 3600 }],
  ["lease response", leaseResponseSchema, LEASE_RESPONSE],
  ["lease release response", leaseReleaseResponseSchema, { leaseId: `lea_${ULID}`, releasedAt: NOW }],
  ["artifacts query", artifactsQuerySchema, { channel: "stable", slug: "cli", platform: "linux-amd64" }],
  ["artifacts latest query", artifactsLatestQuerySchema, { slug: "cli" }],
  ["artifacts response", artifactsResponseSchema, { data: [ARTIFACT_RELEASE] }],
  ["artifact download params", artifactDownloadParamsSchema, { fileId: `arf_${ULID}` }],
  [
    "artifact download response",
    artifactDownloadResponseSchema,
    { url: "https://cdn.acme.com/f?sig=1", expiresAt: NOW },
  ],
];

describe("/v1/instance/* bodies are tolerant to unknown keys and strict on known ones (contratos 0 and 3)", () => {
  for (const [name, schema, sample] of BODIES) {
    test(`a ${name} with an unknown key passes and drops it`, () => {
      const parsed = schema.safeParse({ ...sample, futureField: { any: ["thing"] } });
      expect(parsed.success).toBe(true);
      expect(parsed.data).not.toHaveProperty("futureField");
    });

    test(`a ${name} with a known key of the wrong type fails`, () => {
      for (const key of Object.keys(sample)) {
        const value = sample[key];
        const wrong = typeof value === "string" ? 12 : "wrong";
        expect({ key, ok: schema.safeParse({ ...sample, [key]: wrong }).success }).toEqual({ key, ok: false });
      }
    });
  }

  test("an empty body is valid where every field is optional", () => {
    for (const schema of [refreshBodySchema, deactivateBodySchema, leaseRequestSchema, artifactsQuerySchema]) {
      expect(schema.safeParse({}).success).toBe(true);
    }
    expect(heartbeatBodySchema.safeParse({}).success).toBe(false);
    expect(artifactsLatestQuerySchema.safeParse({}).success).toBe(false);
  });
});

describe("refresh and heartbeat (01 4.5 and 5.8)", () => {
  test("every reason of the unified list is accepted and an unknown reason is opaque text", () => {
    for (const reason of REFRESH_REASONS) {
      expect(refreshResponseSchema.safeParse({ ...HEARTBEAT_RESPONSE, reason }).success).toBe(true);
    }
    expect(refreshReasonOrOpaqueSchema.safeParse("seat_rebalanced").success).toBe(true);
    expect(refreshReasonOrOpaqueSchema.safeParse("Foo-1").success).toBe(true);
    expect(refreshResponseSchema.safeParse({ ...HEARTBEAT_RESPONSE, reason: 7 }).success).toBe(false);
    expect(refreshReasonOrOpaqueSchema.safeParse("x".repeat(65)).success).toBe(false);
  });

  test("serverStatus is one of the four statuses", () => {
    for (const serverStatus of ["active", "suspended", "ended", "revoked"]) {
      expect(refreshResponseSchema.safeParse({ ...HEARTBEAT_RESPONSE, serverStatus }).success).toBe(true);
    }
    expect(refreshResponseSchema.safeParse({ ...HEARTBEAT_RESPONSE, serverStatus: "expired" }).success).toBe(false);
  });

  test("the bodies carry labels and usage within their caps", () => {
    const labels = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, "v"]));
    expect(refreshBodySchema.safeParse({ labels }).success).toBe(false);
    const usage = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`u${index}`, 1]));
    expect(heartbeatBodySchema.safeParse({ usage }).success).toBe(false);
    expect(refreshBodySchema.safeParse({ version: "v".repeat(65) }).success).toBe(false);
  });

  test("a heartbeat response never carries a bundle and the epoch never travels in a body", () => {
    expect(heartbeatResponseSchema.parse({ ...HEARTBEAT_RESPONSE, bundle: BUNDLE })).not.toHaveProperty("bundle");
    expect(refreshBodySchema.parse({ epoch: 3 })).not.toHaveProperty("epoch");
    expect(activateBodySchema.parse({ request: JWS, takeover: true })).toEqual({ request: JWS });
    expectTypeOf<RefreshResponse["serverEpoch"]>().toEqualTypeOf<number | undefined>();
  });

  test("ids carry their prefixes and dates are RFC 3339", () => {
    expect(activateResponseSchema.safeParse({ ...ACTIVATE_RESPONSE, activationId: `lic_${ULID}` }).success).toBe(false);
    expect(activateResponseSchema.safeParse({ ...ACTIVATE_RESPONSE, serverTime: 1795000000 }).success).toBe(false);
    expect(activateResponseSchema.safeParse({ ...ACTIVATE_RESPONSE, relay: true }).success).toBe(true);
    expect(revocationsQuerySchema.safeParse({ aud: `prod_${ULID}`, mod: "dev" }).success).toBe(false);
  });
});

describe("challenge (01 4.5, F 4.8)", () => {
  test("the nonce is 16 bytes in base64url", () => {
    const challenge = (nonce: string) => challengeResponseSchema.safeParse({ nonce, serverTime: NOW, expiresIn: 300 });
    expect(challenge("Zb3xYq9TqzD0vH2kq7L1mA").success).toBe(true);
    expect(challenge("Zb3xYq9TqzD0vH2kq7L1mB").success).toBe(false);
    expect(challenge("abc").success).toBe(false);
  });
});

describe("leases and artifacts (07 5.8, 08 4.3)", () => {
  test("a lease asks for a positive number of seconds", () => {
    expect(leaseRequestSchema.safeParse({ seconds: 0 }).success).toBe(false);
    expect(leaseRequestSchema.safeParse({ seconds: 1.5 }).success).toBe(false);
  });

  test("artifact files are downloaded by their arf_ id and listed with safe paths", () => {
    const withPath = (path: string) => ({
      data: [{ ...ARTIFACT_RELEASE, files: [{ ...ARTIFACT_RELEASE.files[0], path }] }],
    });
    expect(artifactsResponseSchema.safeParse(withPath("bin/app")).success).toBe(true);
    expect(artifactsResponseSchema.safeParse(withPath("/etc/passwd")).success).toBe(false);
    for (const path of ["../x", "a/../b", "./a", "bin/..", "a/./b", "..", "."]) {
      expect(artifactsResponseSchema.safeParse(withPath(path)).success).toBe(false);
    }
    expect(artifactsResponseSchema.safeParse(withPath("a/.config/b..c")).success).toBe(true);
    expect(artifactDownloadParamsSchema.safeParse({ fileId: `art_${ULID}` }).success).toBe(false);
    expect(artifactsQuerySchema.safeParse({ slug: "Cli" }).success).toBe(false);
  });
});

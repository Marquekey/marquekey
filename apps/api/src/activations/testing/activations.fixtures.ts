import { randomBytes } from "node:crypto";
import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { createActivationRequest, thumbprint } from "@marquekey/format/sign";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { numericDate } from "@marquekey/platform/time";
import { generateKeyPair } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import { type LicenseSetup, withLicense } from "../../licenses/testing/licenses.fixtures.ts";

export const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7Q0PERAT0R0000000001",
  mode: "test",
  resellerId: null,
  isOperator: true,
};

export interface Instance {
  key: Awaited<ReturnType<typeof generateKeyPair>>;
  jkt: string;
}

export interface Licensed extends LicenseSetup {
  licenseKey: string;
}

export interface ActivationRequestInput {
  epoch?: number;
  takeover?: boolean;
  iat?: number;
  product?: string;
  mode?: "test" | "live";
  licenseKey?: string;
  licenseKeyHash?: string;
  version?: string;
  usage?: Record<string, number>;
}

export async function newInstance(): Promise<Instance> {
  const key = await generateKeyPair();
  return { key, jkt: await thumbprint(new Uint8Array(Buffer.from(key.jwk.pub, "base64url"))) };
}

export function instanceKeyOf(instance: Instance) {
  return { jwk: instance.key.jwk, privateKey: instance.key.signingKey };
}

export function newLicenseKey(): string {
  return `${KEY_PREFIXES.licenseKeyTest.prefix}${randomBytes(24).toString("base64url")}`;
}

export function licenseKeyHash(licenseKey: string): string {
  return hashLicenseKey(licenseKey);
}

export function activationFixtures(harness: Harness) {
  const now = () => numericDate(harness.clock.now());
  const eventRowsOf = (setup: LicenseSetup, action: string) =>
    harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, action)));
  return {
    now,
    async licensed(input: Parameters<typeof withLicense>[1] = {}): Promise<Licensed> {
      const setup = await withLicense(harness, input);
      const licenseKey = newLicenseKey();
      await makeLicenseKey(setup.ctx, { license: setup.license, keyHash: licenseKeyHash(licenseKey) });
      return { ...setup, licenseKey };
    },
    async activationRequest(setup: Licensed, instance: Instance, input: ActivationRequestInput = {}) {
      return createActivationRequest({
        key: instanceKeyOf(instance),
        product: input.product ?? setup.scope.productId,
        mode: input.mode ?? "test",
        credential:
          input.licenseKeyHash === undefined
            ? { licenseKey: input.licenseKey ?? setup.licenseKey }
            : { licenseKeyHash: input.licenseKeyHash },
        epoch: input.epoch ?? 0,
        takeover: input.takeover,
        hostname: "build-01.internal",
        labels: { region: "eu-west" },
        ...(input.version === undefined ? {} : { version: input.version }),
        ...(input.usage === undefined ? {} : { usage: input.usage }),
        now: input.iat ?? now(),
      });
    },
    rowsOf(setup: LicenseSetup) {
      return harness.db.select().from(activations).where(eq(activations.licenseId, setup.license.id));
    },
    eventRowsOf,
    async eventsOf(setup: LicenseSetup, action: string) {
      const rows = await eventRowsOf(setup, action);
      return rows.map((row) => row.data as Record<string, unknown>);
    },
  };
}

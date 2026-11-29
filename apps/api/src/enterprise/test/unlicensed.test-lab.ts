import { expect } from "bun:test";
import { createDb } from "@marquekey/db";
import { instanceLicense } from "@marquekey/db/instance";
import { createActivationRequest, signInstanceRequest } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { type Instance, type Licensed, newInstance } from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import type { Harness, Request, TestPrincipal } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";

export const TEST_LICENSE_KEY = "mk_lic_live_correct-horse-battery-staple";

export type LockedApp = ReturnType<Harness["withRoutes"]>;

export interface Locked {
  issuer: MarquekeyIssuer;
  app: LockedApp;
  deps: Deps;
}

export function unlicensedLab(harness: Harness) {
  let issuers: MarquekeyIssuer[] = [];
  const operatorOf = (): TestPrincipal => ({ ...harness.principal({ mode: "test" }), isOperator: true });

  async function lock(extra: Partial<Deps> = {}): Promise<Locked> {
    const issuer = await startMarquekeyIssuer(harness.clock.now);
    issuers.push(issuer);
    const deps: Deps = { ...harness.deps, ...extra, marquekeyPublicKeys: [issuer.publicKey] };
    return { issuer, app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps), deps };
  }

  async function install(locked: Locked, input: { features: string[]; limits?: Record<string, number> }) {
    const offline = await locked.app.request(operatorOf(), "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: TEST_LICENSE_KEY,
    });
    const bundle = await locked.issuer.answer((offline.json as { request: string }).request, "file", {
      features: input.features,
      limits: input.limits ?? {},
    });
    const installed = await locked.app.request(operatorOf(), "POST", "/v1/marquekey-license/install", { bundle });
    expect(installed.status, installed.text).toBe(200);
  }

  async function reset() {
    await Promise.all(issuers.map((issuer) => issuer.close()));
    issuers = [];
    await harness.db.delete(instanceLicense);
  }

  function track(issuer: MarquekeyIssuer) {
    issuers.push(issuer);
    return issuer;
  }

  async function onSmallPool<T>(max: number, run: (locked: Locked) => Promise<T>): Promise<T> {
    const pool = createDb(harness.deps.config.DATABASE_URL, { max });
    try {
      return await run(await lock({ db: pool.db }));
    } finally {
      await pool.close();
    }
  }

  return { operatorOf, track, lock, install, reset, onSmallPool };
}

export function codeOf(response: { json: unknown }) {
  return (response.json as { code?: string } | null)?.code;
}

export function expectNotLicensed(response: { status: number; json: unknown }, capability?: string) {
  expect([response.status, codeOf(response)]).toEqual([403, "feature_not_licensed"]);
  if (capability !== undefined) {
    expect(response.json).toMatchObject({ capability });
  }
}

export function expectLimitReached(response: { status: number; json: unknown }) {
  expect([response.status, codeOf(response)]).toEqual([409, "marquekey_limit_reached"]);
}

export function endCustomer(harness: Harness, licensed: Licensed, host = "localhost") {
  let instance: Instance | null = null;
  const epoch = 0;
  const base = `http://${host}`;
  return {
    async activate(request: Request = harness.request) {
      instance = await newInstance();
      const signed = await createActivationRequest({
        key: { jwk: instance.key.jwk, privateKey: instance.key.signingKey },
        product: licensed.scope.productId,
        mode: "test",
        credential: { licenseKey: licensed.licenseKey },
        epoch,
        now: numericDate(harness.clock.now()),
      });
      const response = await request(null, "POST", `${base}/v1/instance/activate`, { request: signed.token });
      expect(response.status, response.text).toBe(201);
      return response;
    },
    async refresh(request: Request = harness.request) {
      if (instance === null) {
        throw new Error("the instance is not activated");
      }
      harness.clock.advance(SECONDS.minute * 1000);
      const headers = await signInstanceRequest({
        method: "POST",
        url: `${base}/v1/instance/refresh`,
        body: "{}",
        license: licensed.license.id,
        epoch,
        jwk: instance.key.jwk,
        privateKey: instance.key.signingKey,
        now: numericDate(harness.clock.now()),
      });
      const response = await request(null, "POST", `${base}/v1/instance/refresh`, {}, { headers });
      expect(response.status, response.text).toBe(200);
      const body = response.json as { serverStatus: string; bundle?: string };
      expect(body.serverStatus).toBe("active");
      if (body.bundle !== undefined) {
        const verified = await verifyBundle(body.bundle, {
          product: licensed.scope.productId,
          instance: instance.jkt,
          now: numericDate(harness.clock.now()),
          roots: [licensed.publicKey],
          memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
        });
        expect(verified.state.result).toBe("valid");
      }
      return body;
    },
    async heartbeat(request: Request = harness.request) {
      if (instance === null) {
        throw new Error("the instance is not activated");
      }
      harness.clock.advance(SECONDS.minute * 1000);
      const payload = { usage: {} };
      const headers = await signInstanceRequest({
        method: "POST",
        url: `${base}/v1/instance/heartbeat`,
        body: JSON.stringify(payload),
        license: licensed.license.id,
        epoch,
        jwk: instance.key.jwk,
        privateKey: instance.key.signingKey,
        now: numericDate(harness.clock.now()),
      });
      const response = await request(null, "POST", `${base}/v1/instance/heartbeat`, payload, { headers });
      expect(response.status, response.text).toBe(200);
      return response.json as { serverStatus: string };
    },
  };
}

export async function withinSeconds<T>(seconds: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still waiting after ${seconds} s`)), seconds * 1000);
  });
  try {
    return await Promise.race([work, stuck]);
  } finally {
    clearTimeout(timer);
  }
}

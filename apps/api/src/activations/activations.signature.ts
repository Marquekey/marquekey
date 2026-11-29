import { modeSchema } from "@marquekey/contracts/primitives";
import { readInstanceRequestHeaders, verifyInstanceRequest } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import type { Policy } from "../infra/authz.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { vendorOfLicense } from "../licenses/licenses.service.ts";
import { closedVendorCheckIn } from "./activations.instance.ts";
import {
  activationNotFound,
  activationOfInstance,
  assertInstanceHost,
  claimInstanceNonce,
  instanceJwkOf,
  rejectedRequest,
  serverTimeOf,
} from "./activations.service.ts";

export const requireInstanceSignature: Policy = {
  name: "requireInstanceSignature",
  scope: "signed",
  middleware: async (c, next) => {
    const deps = c.var.deps;
    const now = deps.now();
    const window = await perMinute(deps.db, "rateLimit.instancePerIpPerMinute");
    await enforceRateLimit(deps.db, `instance:signed:${rateLimitAddress(c.var.clientIp)}`, window, now);
    const headers = (() => {
      try {
        return readInstanceRequestHeaders(c.req.raw.headers);
      } catch {
        throw new AppError(
          "invalid_signature",
          defineMessage("the request lacks a valid Marquekey-Instance signature"),
          {},
          serverTimeOf(now),
        );
      }
    })();
    const vendorId = await vendorOfLicense(deps.db, headers.license);
    const scoped = vendorId === null ? null : await withVendor(deps, vendorId);
    const activation = scoped ? await activationOfInstance(scoped.db, headers.license, headers.jkt) : null;
    if (!scoped || !activation) {
      const closed = await closedVendorCheckIn(deps, c.req.routePath, new URL(c.req.url).hostname);
      if (closed) {
        return c.json(closed, 200);
      }
      throw activationNotFound();
    }
    const verified = await verifyInstanceRequest({
      method: c.req.method,
      url: c.req.url,
      body: new Uint8Array(await c.req.arrayBuffer()),
      headers: c.req.raw.headers,
      jwk: instanceJwkOf(activation),
      now: numericDate(now),
    }).catch((error: unknown) => {
      throw rejectedRequest(error, now);
    });
    await claimInstanceNonce(scoped, verified.jkt, verified.nonce);
    await assertInstanceHost(scoped, new URL(c.req.url).hostname, activation);
    const signed = {
      activationId: activation.id,
      vendorId: activation.vendorId,
      productId: activation.productId,
      mode: modeSchema.parse(activation.mode),
      licenseId: activation.licenseId,
      instanceJkt: activation.instanceJkt,
      epoch: verified.epoch,
      signedAt: fromNumericDate(verified.timestamp),
      fingerprint: verified.fingerprint,
    };
    c.set("instance", signed);
    c.set("signedInstance", signed);
    c.set("deps", scoped);
    await next();
  },
};

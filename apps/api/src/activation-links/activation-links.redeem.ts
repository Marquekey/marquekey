import { activationLinks } from "@marquekey/db/activation-links";
import { licenses } from "@marquekey/db/licenses";
import { hashLicenseKeyLkh } from "@marquekey/platform/secrets";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { type ActivateInput, activateLicense, verifiedActivationRequest } from "../activations/activations.activate.ts";
import { instanceActor } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { activationCodeInvalid, limitCodeAttempts } from "./activation-links.service.ts";

export async function redeemActivationCode(deps: Deps, input: ActivateInput) {
  const now = deps.now();
  const window = await perMinute(deps.db, "rateLimit.activatePerIpPerMinute");
  await enforceRateLimit(deps.db, `instance:activate:${rateLimitAddress(input.ip)}`, window, now);
  await limitCodeAttempts(deps, input.ip);
  const verified = await verifiedActivationRequest(input.request, now);
  const codeHash = verified.claims.alc === undefined ? null : hashLicenseKeyLkh(verified.claims.alc);
  const [owner] =
    codeHash === null
      ? []
      : await deps.db
          .select({ vendorId: activationLinks.vendorId })
          .from(activationLinks)
          .where(eq(activationLinks.codeHash, codeHash));
  if (!owner || codeHash === null) {
    throw activationCodeInvalid();
  }
  const scoped = await withVendor(deps, owner.vendorId);
  const [found] = await scoped.db
    .select({ link: activationLinks, license: licenses })
    .from(activationLinks)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activationLinks.vendorId),
        eq(licenses.productId, activationLinks.productId),
        eq(licenses.mode, activationLinks.mode),
        eq(licenses.id, activationLinks.licenseId),
      ),
    )
    .where(
      and(
        eq(activationLinks.codeHash, codeHash),
        eq(activationLinks.productId, verified.claims.aud),
        verified.claims.mod === "live" ? eq(activationLinks.mode, "live") : ne(activationLinks.mode, "live"),
        isNull(activationLinks.redeemedAt),
        gt(activationLinks.expiresAt, now),
      ),
    );
  if (!found) {
    throw activationCodeInvalid();
  }
  const { link } = found;
  return activateLicense(scoped, input, verified, found.license, {
    assertHeld: async (tx) => {
      const [open] = await tx
        .select({ id: activationLinks.id })
        .from(activationLinks)
        .where(
          and(
            eq(activationLinks.vendorId, link.vendorId),
            eq(activationLinks.id, link.id),
            isNull(activationLinks.redeemedAt),
            gt(activationLinks.expiresAt, deps.now()),
          ),
        )
        .for("update");
      if (!open) {
        throw activationCodeInvalid();
      }
    },
    onActivated: async (tx, license, activation) => {
      const at = deps.now();
      await tx
        .update(activationLinks)
        .set({ redeemedAt: at, activationId: activation.id })
        .where(and(eq(activationLinks.vendorId, link.vendorId), eq(activationLinks.id, link.id)));
      await recordEvent(tx, instanceActor(activation), {
        action: "activation_link.redeemed",
        ...licenseEventBase(license, at),
        data: { activationLinkId: link.id, licenseId: license.id, activationId: activation.id },
      });
    },
  });
}

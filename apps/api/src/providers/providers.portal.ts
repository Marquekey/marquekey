import { paymentProviders, providerSubscriptions } from "@marquekey/db/providers";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { providerClientOf, providerFailure } from "./providers.service.ts";

export async function providerBillingUrl(
  deps: Deps,
  license: { vendorId: string; productId: string; mode: string; id: string },
): Promise<string | null> {
  const [row] = await deps.db
    .select({ provider: paymentProviders, subscription: providerSubscriptions })
    .from(providerSubscriptions)
    .innerJoin(
      paymentProviders,
      and(
        eq(paymentProviders.vendorId, providerSubscriptions.vendorId),
        eq(paymentProviders.mode, providerSubscriptions.mode),
        eq(paymentProviders.id, providerSubscriptions.providerId),
      ),
    )
    .where(
      and(
        eq(providerSubscriptions.vendorId, license.vendorId),
        eq(providerSubscriptions.productId, license.productId),
        eq(providerSubscriptions.mode, license.mode),
        eq(providerSubscriptions.licenseId, license.id),
        eq(paymentProviders.status, "active"),
      ),
    )
    .orderBy(desc(providerSubscriptions.syncedAt), desc(providerSubscriptions.id))
    .limit(1);
  if (!row) {
    return null;
  }
  const client = await providerClientOf(deps, row.provider);
  const url = await client
    .customerPortalUrl({
      customerId: row.subscription.externalCustomerId,
      subscriptionId: row.subscription.externalSubscriptionId,
    })
    .catch((error: unknown) => {
      throw providerFailure(error);
    });
  if (url === null) {
    throw new AppError("provider_unavailable", defineMessage("the provider gave no billing page for this license"));
  }
  return url;
}

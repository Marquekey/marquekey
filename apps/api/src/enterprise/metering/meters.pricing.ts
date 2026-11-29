import { defineMessage } from "@marquekey/i18n";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import type { Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { productStripeConnection } from "../../infra/products.ts";
import { connectionClient, missingStripePermissions } from "../../stripe-connections/stripe-connections.service.ts";

export const METERING_STRIPE_RESOURCES = [
  "products",
  "prices",
  "subscriptions",
  "invoices",
  "invoice_items",
  "invoice_payments",
] as const;

export interface PricingScope {
  vendorId: string;
  productId: string;
  mode: string;
}

function requiresStripe(extra: Record<string, unknown>) {
  return new AppError(
    "metering_requires_stripe",
    defineMessage("Billing by usage needs a Stripe connection with the right permissions"),
    {},
    extra,
  );
}

export async function assertCanPrice(deps: Deps, scope: PricingScope): Promise<void> {
  await assertCapabilityEnabled(deps, "usage.metering", scope.vendorId);
  const found = await productStripeConnection(deps.db, scope);
  const connection = found?.connection;
  if (connection?.status !== "active") {
    throw requiresStripe({ reason: "no_connection", missing: [], formUrl: null });
  }
  if (connection.kind !== "api_key") {
    return;
  }
  const client = await connectionClient(deps, connection);
  const { missing, formUrl } = await missingStripePermissions(client, METERING_STRIPE_RESOURCES, scope.mode);
  if (missing.length > 0) {
    throw requiresStripe({ reason: "missing_permissions", missing, formUrl });
  }
}

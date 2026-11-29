import { customers } from "@marquekey/db/customers";
import { plans } from "@marquekey/db/plans";
import { storeSettings } from "@marquekey/db/store-settings";
import type { SeededRandom } from "@marquekey/db/testing/fixtures";
import { type LicenseRow, makeLicense, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { licenseKeyHash, newLicenseKey } from "../../activations/testing/activations.fixtures.ts";
import type { Harness } from "../../infra/testing.ts";
import { type Buyer, openShop, type Shop } from "../../stripe-events/testing/stripe-events.fixtures.ts";

export async function offlineShop(harness: Harness, random: SeededRandom) {
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: true, portalOfflineEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  return s;
}

export async function keyedLicense(
  harness: Harness,
  s: Shop,
  who: Buyer,
): Promise<{ license: LicenseRow; licenseKey: string }> {
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, who.customerId));
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!(customer && plan)) {
    throw new Error("the shop has no customer or plan");
  }
  const license = await makeLicense(s.ctx, {
    plan,
    customer,
    term: "fixed",
    contractEndsAt: addDays(harness.clock.now(), 365),
  });
  const licenseKey = newLicenseKey();
  await makeLicenseKey(s.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
  return { license, licenseKey };
}

export function portalCall(harness: Harness, s: Shop, who: Pick<Buyer, "cookie">) {
  return (method: string, path: string, body?: unknown) =>
    harness.request(null, method, `http://${s.host}${path}`, body, {
      headers: { origin: `http://${s.host}`, cookie: who.cookie },
    });
}

import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeRequestLog } from "@marquekey/db/testing/request-logs.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  if (ctx.tenant.mode === "live") {
    return;
  }
  await makeRequestLog(ctx, { productId: null, operationId: "apiKeys.list" });
  const scoped = await seedSharedProduct(ctx);
  await makeRequestLog(scoped, {
    operationId: null,
    method: "POST",
    route: "/v1/instance/activate",
    path: "/v1/instance/activate",
    status: 409,
    code: "instance_limit_reached",
    credentialKind: "instance",
  });
}

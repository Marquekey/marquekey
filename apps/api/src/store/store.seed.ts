import { plans } from "@marquekey/db/plans";
import { productHosts } from "@marquekey/db/product-hosts";
import { products } from "@marquekey/db/products";
import { addons, prices, storePlans, supportLevels } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { DEV_SEED_MODE, type DevSeed } from "../infra/seeds.registry.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";

const DEV_STORE_HOST = "acme.localhost";

export const seeds: readonly DevSeed[] = [
  {
    id: "store",
    order: 30,
    run: async (deps, seeded) => {
      const first = seeded.licenses[0];
      if (!first) {
        return [];
      }
      const now = deps.now();
      const scope = { vendorId: seeded.vendorId, productId: first.productId, mode: DEV_SEED_MODE };
      const [product] = await deps.db
        .select({ slug: products.slug })
        .from(products)
        .where(eq(products.id, first.productId));
      const planRows = await deps.db
        .select({ id: plans.id, slug: plans.slug })
        .from(plans)
        .where(
          and(eq(plans.vendorId, scope.vendorId), eq(plans.productId, scope.productId), eq(plans.mode, scope.mode)),
        );
      const starter = planRows.find((plan) => plan.slug === "starter");
      const business = planRows.find((plan) => plan.slug === "business");
      if (!starter || !business) {
        return [];
      }
      await deps.db.transaction(async (tx) => {
        await seedSupportLevels(tx, scope, now);
        for (const [key, monthlyAmount] of [
          ["standard", 4900],
          ["priority", 14_900],
        ] as const) {
          await tx
            .update(supportLevels)
            .set({ monthlyAmount })
            .where(
              and(
                eq(supportLevels.vendorId, scope.vendorId),
                eq(supportLevels.productId, scope.productId),
                eq(supportLevels.mode, scope.mode),
                eq(supportLevels.key, key),
              ),
            );
        }
        await tx
          .update(storeSettings)
          .set({
            storeEnabled: true,
            checkoutEnabled: true,
            contactSalesEnabled: true,
            pricingModels: ["plans", "calculator"],
            allFeaturesMonthly: 5000,
          })
          .where(
            and(
              eq(storeSettings.vendorId, scope.vendorId),
              eq(storeSettings.productId, scope.productId),
              eq(storeSettings.mode, scope.mode),
            ),
          );
        const price = { ...scope, createdAt: now, updatedAt: now };
        await tx.insert(prices).values([
          { ...price, id: newId("prc_", now), kind: "plan", planId: starter.id, monthlyAmount: 2900 },
          {
            ...price,
            id: newId("prc_", now),
            kind: "plan",
            planId: business.id,
            monthlyAmount: 9900,
            onceAmount: 199_000,
          },
          { ...price, id: newId("prc_", now), kind: "feature", featureKey: "reports", monthlyAmount: 1500 },
          { ...price, id: newId("prc_", now), kind: "feature", featureKey: "exports", monthlyAmount: 2000 },
          { ...price, id: newId("prc_", now), kind: "feature", featureKey: "sso", monthlyAmount: 3500 },
        ]);
        const preset = { ...scope, isPublished: true, createdAt: now, updatedAt: now };
        await tx.insert(storePlans).values([
          {
            ...preset,
            id: newId("spl_", now),
            planId: starter.id,
            nameLabels: { en: "Starter", es: "Inicial", "pt-BR": "Inicial" },
            descriptionLabels: {
              en: "For one team getting started.",
              es: "Para un equipo que empieza.",
              "pt-BR": "Para uma equipe que está começando.",
            },
            defaultInterval: "P1Y",
            sortOrder: 1,
          },
          {
            ...preset,
            id: newId("spl_", now),
            planId: business.id,
            nameLabels: { en: "Business", es: "Empresa", "pt-BR": "Empresarial" },
            descriptionLabels: {
              en: "Every feature, for several instances.",
              es: "Todas las features, para varias instancias.",
              "pt-BR": "Todos os recursos, para várias instâncias.",
            },
            defaultInterval: "P1Y",
            defaultInstances: 2,
            sortOrder: 2,
          },
        ]);
        await tx.insert(addons).values({
          ...scope,
          id: newId("add_", now),
          kind: "limit",
          limitKey: "seats",
          unitMonthly: 300,
          unitOnce: 6000,
          maxUnits: 100,
          createdAt: now,
          updatedAt: now,
        });
        await tx.insert(productHosts).values({
          id: newId("host_", now),
          vendorId: scope.vendorId,
          productId: scope.productId,
          mode: null,
          host: DEV_STORE_HOST,
          source: "installer",
          verificationToken: "dev",
          verifiedAt: now,
          createdAt: now,
        });
      });
      return [
        `store of ${product?.slug ?? scope.productId} in test mode: http://${DEV_STORE_HOST}:5160/test/${product?.slug ?? ""}`,
      ];
    },
  },
];

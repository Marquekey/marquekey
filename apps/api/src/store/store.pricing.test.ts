import { describe, expect, test } from "bun:test";
import type { Interval } from "@marquekey/db/store-settings";
import {
  type LimitAddonLine,
  type PerpetualSelection,
  type PricingSettings,
  pricePerpetual,
  priceSubscription,
  type SubscriptionSelection,
} from "./store.pricing.ts";

const SETTINGS: PricingSettings = {
  allFeaturesMonthly: 20_000,
  discountPercent: { P1M: 0, P3M: 5, P6M: 10, P1Y: 25 },
  instancesMax: 10,
  support: [
    { key: "community", rank: 0, monthlyAmount: 0 },
    { key: "standard", rank: 1, monthlyAmount: 5000 },
    { key: "priority", rank: 2, monthlyAmount: 15_000 },
    { key: "business", rank: 3, monthlyAmount: 50_000 },
    { key: "enterprise", rank: 4, monthlyAmount: null },
  ],
};

const PRICES = new Map<string, number>([
  ["sso", 8000],
  ["scim", 4000],
  ["reports_pdf", 3000],
  ["siem", 5000],
  ["whitelabel", 5000],
  ["exports", 6000],
]);

const ALL = [...PRICES.keys()];

const seats = (overrides: Partial<LimitAddonLine> = {}): LimitAddonLine => ({
  unitMonthly: 1000,
  unitOnce: 10_000,
  maxUnits: 500,
  units: 1,
  eligible: true,
  ...overrides,
});

const calculator = (overrides: Partial<SubscriptionSelection> = {}): SubscriptionSelection => ({
  base: { model: "calculator", features: ALL },
  featurePrices: PRICES,
  interval: "P1M",
  instances: 1,
  addons: [],
  supportLevel: null,
  includedSupportLevel: null,
  offline: null,
  ...overrides,
});

const plan = (monthlyAmount: number, overrides: Partial<SubscriptionSelection> = {}) =>
  calculator({ base: { model: "plans", monthlyAmount }, ...overrides });

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return "no error";
};

describe("calculator subscription", () => {
  test.each([
    ["P1M", 20_000, 20_000],
    ["P3M", 19_000, 57_000],
    ["P6M", 18_000, 108_000],
    ["P1Y", 15_000, 180_000],
  ] as [Interval, number, number][])(
    "all features, %s: %i per month per instance, %i charged per period",
    (interval, perInstance, amount) => {
      const quote = priceSubscription(SETTINGS, calculator({ interval }));
      expect(quote.perInstance).toBe(perInstance);
      expect(quote.amount).toBe(amount);
      expect(quote.unitAmount).toBe(amount);
    },
  );

  test("a partial selection costs its sum with the period discount, rounding half up", () => {
    const quote = priceSubscription(
      SETTINGS,
      calculator({ base: { model: "calculator", features: ["sso", "scim", "whitelabel"] }, interval: "P1Y" }),
    );
    expect(quote.base).toBe(17_000);
    expect(quote.perInstance).toBe(12_750);
    const odd = priceSubscription(
      { ...SETTINGS, allFeaturesMonthly: 99_999 },
      calculator({
        base: { model: "calculator", features: ["a"] },
        featurePrices: new Map([["a", 12_345]]),
        interval: "P3M",
      }),
    );
    expect(odd.perInstance).toBe(11_728);
  });

  test("the features part never goes above the price of every feature", () => {
    expect(priceSubscription(SETTINGS, calculator()).base).toBe(20_000);
    const three = calculator({ base: { model: "calculator", features: ["sso", "siem", "exports"] } });
    expect(priceSubscription(SETTINGS, three).base).toBe(19_000);
    expect(priceSubscription({ ...SETTINGS, allFeaturesMonthly: null }, calculator()).base).toBe(31_000);
  });

  test("instances multiply the price and limit add-ons are charged per instance", () => {
    const quote = priceSubscription(
      SETTINGS,
      calculator({ interval: "P1Y", instances: 3, addons: [seats({ units: 10 })] }),
    );
    expect(quote.perInstance).toBe(22_500);
    expect(quote.perMonth).toBe(67_500);
    expect(quote.amount).toBe(810_000);
    expect(quote.unitAmount).toBe(270_000);
  });

  test("rejects an empty selection, a feature without price, a period that is off and bad quantities", () => {
    const features = (list: string[]) => calculator({ base: { model: "calculator", features: list } });
    expect(codeOf(() => priceSubscription(SETTINGS, features([])))).toBe("invalid_terms");
    expect(codeOf(() => priceSubscription(SETTINGS, features(["billing"])))).toBe("invalid_terms");
    expect(codeOf(() => priceSubscription(SETTINGS, features(["sso", "sso"])))).toBe("invalid_terms");
    const noQuarterly = { ...SETTINGS, discountPercent: { P1M: 0, P1Y: 25 } };
    expect(codeOf(() => priceSubscription(noQuarterly, calculator({ interval: "P3M" })))).toBe("interval_unavailable");
    expect(codeOf(() => priceSubscription(SETTINGS, calculator({ instances: 0 })))).toBe("invalid_quantity");
    expect(codeOf(() => priceSubscription(SETTINGS, calculator({ instances: 11 })))).toBe("invalid_quantity");
    expect(codeOf(() => priceSubscription(SETTINGS, calculator({ instances: 1.5 })))).toBe("invalid_quantity");
  });

  test("an offline instance only buys periods from the minimum", () => {
    for (const interval of ["P1M", "P3M"] as const) {
      expect(codeOf(() => priceSubscription(SETTINGS, calculator({ interval, offline: { minInterval: "P6M" } })))).toBe(
        "interval_unavailable",
      );
    }
    expect(priceSubscription(SETTINGS, calculator({ interval: "P6M", offline: { minInterval: "P6M" } })).amount).toBe(
      108_000,
    );
    expect(priceSubscription(SETTINGS, calculator({ offline: { minInterval: null } })).amount).toBe(20_000);
  });

  test("a limit add-on needs a price, units within its maximum and an eligible plan", () => {
    const run = (line: LimitAddonLine) => codeOf(() => priceSubscription(SETTINGS, calculator({ addons: [line] })));
    expect(run(seats({ eligible: false }))).toBe("invalid_addon");
    expect(run(seats({ unitMonthly: null }))).toBe("invalid_addon");
    expect(run(seats({ units: 501 }))).toBe("invalid_addon");
    expect(run(seats({ units: 0 }))).toBe("invalid_addon");
    expect(run(seats({ units: 1.5 }))).toBe("invalid_addon");
  });

  test("a total that does not fit in a safe integer is rejected", () => {
    const huge = calculator({
      base: { model: "plans", monthlyAmount: Number.MAX_SAFE_INTEGER },
      instances: 10,
      interval: "P1Y",
    });
    expect(codeOf(() => priceSubscription(SETTINGS, huge))).toBe("invalid_quantity");
  });
});

describe("plans subscription (fixed price editions)", () => {
  test.each([
    ["P1M", 4900, 4900],
    ["P1Y", 3920, 47_040],
  ] as [Interval, number, number][])(
    "a 4900 plan, %s: %i per instance and month, %i per period",
    (interval, per, total) => {
      const settings = { ...SETTINGS, discountPercent: { P1M: 0, P1Y: 20 } };
      const quote = priceSubscription(settings, plan(4900, { interval }));
      expect(quote.perInstance).toBe(per);
      expect(quote.amount).toBe(total);
    },
  );

  test("instances, a limit add-on and the discount combine", () => {
    const settings = { ...SETTINGS, discountPercent: { P1M: 0, P1Y: 20 } };
    const quote = priceSubscription(
      settings,
      plan(9900, { interval: "P1Y", instances: 5, addons: [seats({ units: 3 })] }),
    );
    expect(quote.base).toBe(9900);
    expect(quote.addonsBase).toBe(3000);
    expect(quote.perInstance).toBe(10_320);
    expect(quote.perMonth).toBe(51_600);
    expect(quote.amount).toBe(619_200);
  });

  test("the features list does not cap a fixed price", () => {
    expect(priceSubscription({ ...SETTINGS, allFeaturesMonthly: 1 }, plan(50_000)).perInstance).toBe(50_000);
  });
});

describe("support", () => {
  test.each([
    ["P1M", "standard", 5000, 5000],
    ["P3M", "standard", 4750, 14_250],
    ["P6M", "standard", 4500, 27_000],
    ["P1Y", "standard", 3750, 45_000],
    ["P1M", "priority", 15_000, 15_000],
    ["P3M", "priority", 14_250, 42_750],
    ["P6M", "priority", 13_500, 81_000],
    ["P1Y", "priority", 11_250, 135_000],
  ] as [Interval, string, number, number][])(
    "%s %s support: %i per month, %i per period, per license",
    (interval, supportLevel, perMonth, perPeriod) => {
      const quote = priceSubscription(SETTINGS, calculator({ interval, supportLevel }));
      expect(quote.supportPerMonth).toBe(perMonth);
      expect(quote.supportAmount).toBe(perPeriod);
    },
  );

  test("support is charged once per license outside the cap of every feature", () => {
    const quote = priceSubscription(SETTINGS, calculator({ interval: "P1Y", instances: 3, supportLevel: "priority" }));
    expect(quote.perInstance).toBe(15_000);
    expect(quote.unitAmount).toBe(180_000);
    expect(quote.perMonth).toBe(56_250);
    expect(quote.amount).toBe(675_000);
    const one = priceSubscription(SETTINGS, calculator({ interval: "P1Y", supportLevel: "priority" }));
    expect(one.supportAmount).toBe(quote.supportAmount);
  });

  test("community is free and a level without a price or outside the catalog is not offered", () => {
    expect(priceSubscription(SETTINGS, calculator()).supportAmount).toBe(0);
    expect(priceSubscription(SETTINGS, calculator({ supportLevel: "community" })).supportAmount).toBe(0);
    expect(codeOf(() => priceSubscription(SETTINGS, calculator({ supportLevel: "enterprise" })))).toBe("invalid_addon");
    expect(codeOf(() => priceSubscription(SETTINGS, calculator({ supportLevel: "gold" })))).toBe("invalid_addon");
  });

  test("an included level charges only the difference with the period discount", () => {
    const included = (supportLevel: string | null) =>
      priceSubscription(SETTINGS, plan(9900, { interval: "P1Y", supportLevel, includedSupportLevel: "standard" }));
    expect(included(null).supportPerMonth).toBe(0);
    expect(included("standard").supportPerMonth).toBe(0);
    expect(included("priority").supportPerMonth).toBe(7500);
    expect(included("priority").supportAmount).toBe(90_000);
    expect(included("business").supportPerMonth).toBe(33_750);
    expect(codeOf(() => included("community"))).toBe("invalid_addon");
    expect(codeOf(() => included("enterprise"))).toBe("invalid_addon");
  });

  test("an included level rounds the discounted difference half up", () => {
    const odd = { ...SETTINGS, support: [...SETTINGS.support, { key: "plus", rank: 5, monthlyAmount: 5001 }] };
    const quote = priceSubscription(
      odd,
      plan(1000, { interval: "P3M", supportLevel: "plus", includedSupportLevel: "standard" }),
    );
    expect(quote.supportPerMonth).toBe(1);
    const tie = priceSubscription(
      { ...odd, discountPercent: { P1M: 50 } },
      plan(1000, { supportLevel: "plus", includedSupportLevel: "standard" }),
    );
    expect(tie.supportPerMonth).toBe(1);
  });

  test("a product without support levels charges nothing for support", () => {
    const quote = priceSubscription({ ...SETTINGS, support: [] }, calculator());
    expect(quote.supportLevel).toBeNull();
    expect(quote.supportAmount).toBe(0);
  });
});

describe("perpetual", () => {
  const perpetual = (overrides: Partial<PerpetualSelection> = {}): PerpetualSelection => ({
    onceAmount: 600_000,
    instances: 1,
    includedInstances: 1,
    instancesAddon: { unitOnce: 300_000, maxUnits: 9 },
    addons: [],
    ...overrides,
  });

  test("the plan is one charge with its included instances", () => {
    const quote = pricePerpetual(SETTINGS, perpetual());
    expect(quote).toMatchObject({ amount: 600_000, extraInstances: 0, instancesAmount: 0, addonsAmount: 0 });
  });

  test("extra instances and limit add-ons are charged for every instance", () => {
    const quote = pricePerpetual(SETTINGS, perpetual({ instances: 3, addons: [seats({ units: 5 })] }));
    expect(quote.amount).toBe(600_000 + 2 * 300_000 + 10_000 * 5 * 3);
    expect(quote.extraInstances).toBe(2);
  });

  test("instances go from the included ones up to the add-on maximum and the store maximum", () => {
    const code = (overrides: Partial<PerpetualSelection>, settings = SETTINGS) =>
      codeOf(() => pricePerpetual(settings, perpetual(overrides)));
    expect(code({ instances: 0 })).toBe("invalid_quantity");
    expect(code({ includedInstances: 2, instances: 1 })).toBe("invalid_quantity");
    expect(code({ instances: 11 })).toBe("invalid_quantity");
    expect(code({ instances: 5 }, { ...SETTINGS, instancesMax: 4 })).toBe("invalid_quantity");
    expect(code({ instances: 2, instancesAddon: null })).toBe("invalid_quantity");
    expect(code({ instances: 2, instancesAddon: { unitOnce: null, maxUnits: 9 } })).toBe("invalid_quantity");
    expect(
      pricePerpetual(SETTINGS, perpetual({ includedInstances: 3, instances: 3, instancesAddon: null })).amount,
    ).toBe(600_000);
  });

  test("a limit add-on without a one-time price is not offered", () => {
    expect(codeOf(() => pricePerpetual(SETTINGS, perpetual({ addons: [seats({ unitOnce: null })] })))).toBe(
      "invalid_addon",
    );
  });
});

describe("currency step", () => {
  test("three decimal currencies price in multiples of 10", () => {
    const quote = priceSubscription({ ...SETTINGS, step: 10 }, plan(1000, { interval: "P1Y" }));
    expect(quote.perInstance % 10).toBe(0);
    expect(quote.amount % 10).toBe(0);
    const odd = priceSubscription({ ...SETTINGS, step: 10 }, plan(1317, { interval: "P3M" }));
    expect(odd.perInstance % 10).toBe(0);
    expect(odd.amount % 10).toBe(0);
  });

  test("two decimal currencies keep the unit", () => {
    expect(priceSubscription(SETTINGS, plan(1317, { interval: "P3M" })).perInstance).toBe(1251);
  });
});

import { expect, test } from "bun:test";
import { featureKeySchema } from "../../../../packages/contracts/src/primitives.ts";
import { type LocaleCode, localeByCode } from "../infra/i18n.ts";
import { builderCopy } from "./builder.copy.ts";
import { formatNumber, monthlyPrice, nameProblem, STORE_STATE } from "./builder.data.ts";

test("the builder accepts a feature or limit name only when the format would sign it", () => {
  const names = ["sso", "reports.export", "sso.users", "a.b.c.d", "seats_2", "x-y", `a${"b".repeat(127)}`];
  const refused = ["Projects", "a:b", "a.b.c.d.e", "1seats", ".sso", "sso.", "a*", "", `a${"b".repeat(128)}`];
  for (const name of [...names, ...refused]) {
    expect(nameProblem(name, []) === null).toBe(featureKeySchema.safeParse(name).success);
  }
  expect(names.every((name) => nameProblem(name, []) === null)).toBe(true);
  expect(refused.every((name) => nameProblem(name, []) === "format")).toBe(true);
});

test("every name the builder suggests or prices passes the same rule", () => {
  for (const copy of Object.values(builderCopy)) {
    const names = [...copy.addLimit.suggestions.map(({ name }) => name), ...Object.keys(copy.store.prices)];
    for (const name of names) {
      expect(nameProblem(name, [])).toBeNull();
    }
  }
});

test("the format error names the same segment maximum that nameProblem allows", () => {
  const words = { en: "four", es: "cuatro", "pt-BR": "quatro" } as const;
  for (const [locale, copy] of Object.entries(builderCopy)) {
    expect(copy.errors.format).toContain(words[locale as keyof typeof words]);
  }
  expect(nameProblem("a.b.c.d", [])).toBeNull();
  expect(nameProblem("a.b.c.d.e", [])).toBe("format");
});

test("the store total is computed from the example prices and formatted per locale", () => {
  for (const [locale, copy] of Object.entries(builderCopy)) {
    const total = monthlyPrice(STORE_STATE, copy.store);
    expect(total).toBe(copy.store.base + (copy.store.prices["sso"] ?? 0));
    const code = locale as LocaleCode;
    expect(formatNumber(1250, code)).toBe(new Intl.NumberFormat(localeByCode(code).numbers).format(1250));
  }
  expect(formatNumber(1000000, "pt-BR")).toBe("1.000.000");
  expect(formatNumber(1000000, "en")).toBe("1,000,000");
});

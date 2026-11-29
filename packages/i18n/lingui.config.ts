import { babelExtractor } from "@lingui/cli/api/extractors/babel";
import { defineConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";
import { defineMessageExtractor } from "./src/i18n.extractor.ts";
import { LOCALE_CODES, SOURCE_LOCALE } from "./src/i18n.locales.ts";

const TESTS = ["**/*.test.ts", "**/*.test.tsx", "**/*.test-*.ts", "**/testdata/**", "**/*.d.ts"];

// biome-ignore lint/style/noDefaultExport: Lingui loads the config from the default export.
export default defineConfig({
  sourceLocale: SOURCE_LOCALE,
  locales: [...LOCALE_CODES],
  fallbackLocales: { default: SOURCE_LOCALE },
  compileNamespace: "es",
  format: formatter({ lineNumbers: false }),
  extractors: [defineMessageExtractor, babelExtractor],
  catalogs: [
    {
      path: "<rootDir>/locales/{locale}/ui",
      include: ["<rootDir>/../../apps/web/src", "<rootDir>/../../apps/root/web/src", "<rootDir>/../ui/src"],
      exclude: TESTS,
    },
    {
      path: "<rootDir>/locales/{locale}/store",
      include: ["<rootDir>/../../apps/store/src", "<rootDir>/../ui/src"],
      exclude: TESTS,
    },
    {
      path: "<rootDir>/locales/{locale}/portal",
      include: ["<rootDir>/../../apps/portal/src", "<rootDir>/../ui/src"],
      exclude: TESTS,
    },
    {
      path: "<rootDir>/locales/{locale}/docs",
      include: ["<rootDir>/../../apps/docs/src", "<rootDir>/../ui/src"],
      exclude: TESTS,
    },
    {
      path: "<rootDir>/locales/{locale}/api",
      include: ["<rootDir>/../../apps/api/src", "<rootDir>/../../apps/root/src", "<rootDir>/../platform/src"],
      exclude: TESTS,
    },
  ],
});

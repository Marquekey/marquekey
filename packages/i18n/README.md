# @marquekey/i18n

Marquekey's Lingui catalogs and the language utilities shared by the API and the web apps.

- Languages: `en` (source), `es` and `pt-BR` (`src/i18n.locales.ts`).
- Catalogs in `locales/<language>/`: `ui` (`apps/web/src`), `store` (`apps/store/src`), `portal` (`apps/portal/src`) and `api` (`apps/api/src`). The three app catalogs also include `packages/ui/src`, and each app passes only its own loaders to `activateLocale` (`import.meta.glob("…/locales/*/<catalog>.mjs")`) so the store and the portal do not bundle catalogs that are not theirs. The `.po` files are committed; the compiled `.mjs` files are not.
- `defineMessage` for the API's messages (no macros) and the extractor that finds them; `i18n.browser.ts` for browser startup; `i18n.vite.ts` with the macros plugin.

Commands:

- `bun run --filter @marquekey/i18n extract` after changing any text (it also removes obsolete messages).
- `bun run --filter @marquekey/i18n compile` (`--strict`) before running the API or the apps.

To add a language: add a folder in `locales/`, an entry in `LOCALES` and run `extract`. The tests check the catalogs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./texts.page.tsx");
const { textsQuery } = await import("./texts.queries.ts");

test("every key of the closed list has a field and shows the saved text of the language", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(textsQuery(null).queryKey, {
        maxCharacters: 500,
        keys: [
          {
            textKey: "store.headline",
            overrides: [{ locale: "en", value: "Licenses for teams", updatedAt: "2026-10-30" }],
          },
          { textKey: "sdk.expired", overrides: [] },
        ],
      });
    },
  });
  assert.match(html, />Licenses for teams</);
  assert.match(html, /Headline/);
  assert.match(html, /License expired/);
  assert.match(html, /Use the default/);
  assert.match(html, /maxLength="500"/);
  assert.doesNotMatch(html, /Marquekey/);
});

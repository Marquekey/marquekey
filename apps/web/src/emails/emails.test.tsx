import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./emails.page.tsx");
const { templatesQuery } = await import("./emails.queries.ts");

const template = (locale: string, source: "default" | "vendor") => ({
  emailKey: "magic_link",
  locale: locale as "en",
  productId: null,
  subject: "Your sign-in link",
  bodyMd: "Use this link: {{link.url}}",
  source,
  updatedAt: null,
});

test("the editor shows the text of the email and only the variables that it has", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(templatesQuery(null).queryKey, {
        keys: [
          {
            emailKey: "magic_link",
            variables: ["brand.name", "link.url", "link.minutes"],
            templates: [template("en", "default"), template("es", "default"), template("pt-BR", "default")],
          },
        ],
      });
    },
  });
  assert.match(html, /value="Your sign-in link"/);
  assert.match(html, /Use this link: \{\{link\.url\}\}/);
  assert.match(html, />link\.minutes</);
  assert.match(html, /Using the default text/);
  assert.match(html, /Send test/);
  assert.doesNotMatch(html, /Use the default</);
  assert.doesNotMatch(html, /Marquekey/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { LICENSE } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { ActivationLinkPage } from "./activate.queries.ts";

const { Page } = await import("./activate.page.tsx");
const { CreateActivationLink } = await import("./activate.create.tsx");
const { activationLinkQuery, deepLinkHref } = await import("./activate.queries.ts");

const LINK: ActivationLinkPage = {
  code: "AB7K-9QZX",
  product: { slug: "acme", name: "Acme Server" },
  planName: "Pro",
  expiresAt: "2026-01-01T00:15:00.000Z",
  deepLink: "acmeapp://activate?code=AB7K-9QZX&server=https%3A%2F%2Flicenses.acme.test",
};

function seeded(data: ActivationLinkPage) {
  return (client: QueryClient) => client.setQueryData(activationLinkQuery(data.code).queryKey, data);
}

test("the page shows the product, the plan, the deep link and the code to type", () => {
  const html = render(Page, { params: { code: LINK.code }, seed: seeded(LINK) });
  assert.match(html, /Activate Acme Server/);
  assert.match(html, /License: Pro/);
  assert.match(html, /href="acmeapp:\/\/activate\?code=AB7K-9QZX&amp;server=/);
  assert.match(html, /Open in Acme Server/);
  assert.match(html, />AB7K-9QZX</);
});

test("without a deep link the page only offers the code", () => {
  const html = render(Page, { params: { code: LINK.code }, seed: seeded({ ...LINK, deepLink: null }) });
  assert.doesNotMatch(html, /Open in/);
  assert.match(html, /Type this code on the license screen of Acme Server/);
});

test("only safe custom schemes become a link", () => {
  assert.equal(deepLinkHref("javascript://activate?code=x"), null);
  assert.equal(deepLinkHref("https://evil.test/activate"), null);
  assert.equal(deepLinkHref(LINK.deepLink), LINK.deepLink);
});

test("the activation link follows the flag of the API: viewers and licenses that no longer serve do not see it", () => {
  assert.match(
    render(() => <CreateActivationLink license={LICENSE} />),
    /Create activation link/,
  );
  assert.equal(
    render(() => <CreateActivationLink license={{ ...LICENSE, isManager: false, canCreateActivationLink: false }} />),
    "",
  );
  assert.equal(
    render(() => (
      <CreateActivationLink license={{ ...LICENSE, status: "suspended", canCreateActivationLink: false }} />
    )),
    "",
  );
});

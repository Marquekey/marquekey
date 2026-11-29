import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { render } from "../infra/testing.tsx";

const { CeilingFields, asksEveryFeature, ceilingOf } = await import("./sign.ceiling.tsx");
const { canBeForClient, isResellerRequest, requestClaims } = await import("./sign.request.ts");
const { Page } = await import("./sign.page.tsx");

const WANT = { features: ["*"], limits: {}, mac: 1_000_000_000 };

function requestOf(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "EdDSA" })}.${encode(claims)}.c2ln`;
}

test("the ceiling starts empty: a request that asks for * is never sent as the ceiling without editing", () => {
  const html = renderToStaticMarkup(<CeilingFields want={WANT} edits={{}} onChange={() => {}} />);
  assert.equal(html.match(/value="\*"/g), null);
  assert.equal(html.match(/value="1000000000"/g), null);
  assert.match(html, /Requested features/);
  const ceiling = ceilingOf({}, "bad limits");
  assert.deepEqual(ceiling.features, []);
  assert.notDeepEqual(ceiling.features, ["*"]);
});

test("a ceiling with * asks for confirmation and one without it does not", () => {
  assert.equal(asksEveryFeature({ features: "reports, *" }), true);
  assert.equal(asksEveryFeature({ features: "reports" }), false);
  assert.equal(asksEveryFeature({}), false);
});

test("a request with a reseller sub or report.sign is recognized as a reseller's", () => {
  assert.equal(isResellerRequest(requestClaims(requestOf({ sub: "rsli_1", want: { cap: ["license.issue"] } }))), true);
  assert.equal(isResellerRequest(requestClaims(requestOf({ want: { cap: ["license.issue", "report.sign"] } }))), true);
  assert.equal(
    isResellerRequest(requestClaims(requestOf({ want: { cap: ["license.issue", "artifact.sign"] } }))),
    false,
  );
  assert.equal(isResellerRequest(requestClaims("")), false);
});

test("the terms of the certificate carry the range of their settings", () => {
  const html = render(Page);
  assert.match(html, /min="30" max="1095"/);
  assert.match(html, /min="0" max="90"/);
  assert.match(html, /min="1" max="1095"/);
});

test("a request without both reseller capabilities cannot be for a client", () => {
  const claims = (cap: string[]) => requestClaims(requestOf({ want: { cap } }));
  assert.equal(canBeForClient(claims(["license.issue", "artifact.sign"])), false);
  assert.equal(canBeForClient(claims(["license.issue"])), false);
  assert.equal(canBeForClient(claims(["license.issue", "report.sign"])), true);
  assert.equal(canBeForClient(requestClaims("")), true);
});

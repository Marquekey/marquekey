import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CardAction, CardHeader } from "./card.tsx";

test("the action of a card header drops under the description until the header is wide enough for two columns", () => {
  const header = renderToStaticMarkup(<CardHeader />);
  const action = renderToStaticMarkup(<CardAction />);
  assert.match(header, /@md\/card-header:has-data-\[slot=card-action\]:grid-cols-\[1fr_auto\]/);
  assert.doesNotMatch(header, /(^|\s)has-data-\[slot=card-action\]:grid-cols/);
  assert.match(action, /\bcol-start-1\b/);
  assert.match(action, /@md\/card-header:col-start-2/);
});

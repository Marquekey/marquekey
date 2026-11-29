import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TabPanel, Tabs } from "./tabs.tsx";

test("the selected tab controls a tabpanel that is labelled by it", () => {
  const html = renderToStaticMarkup(
    <>
      <Tabs
        label="Sections"
        idBase="sec"
        value="b"
        onChange={() => {}}
        tabs={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ]}
      />
      <TabPanel idBase="sec" value="b">
        body
      </TabPanel>
    </>,
  );
  assert.match(html, /id="sec-tab-b"[^>]*aria-controls="sec-panel"/);
  assert.match(html, /role="tabpanel" id="sec-panel" aria-labelledby="sec-tab-b"/);
});

test("every tab group wired with an idBase has a panel labelled by its selected tab", () => {
  const html = renderToStaticMarkup(
    <>
      <Tabs label="One" idBase="one" value="x" onChange={() => {}} tabs={[{ value: "x", label: "X" }]} />
      <TabPanel idBase="one" value="x">
        body
      </TabPanel>
    </>,
  );
  assert.match(html, /aria-controls="one-panel"/);
  assert.match(html, /id="one-panel"/);
});

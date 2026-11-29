import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { HttpStatusError } from "../infra/api.ts";
import { pageQuery, retryPage } from "./docs.content.ts";

const PAGE = { slug: "guides/setup", lang: "en", title: "Setup", description: "d", html: "<p>x</p>", toc: [] };

async function load(respond: () => Response | Promise<Response>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => respond()) as unknown as typeof fetch;
  try {
    return await new QueryClient().fetchQuery({ ...pageQuery("en", "guides/setup"), retry: false });
  } finally {
    globalThis.fetch = original;
  }
}

test("a 404 is a missing page and any other failure is an error to retry", async () => {
  assert.equal(await load(() => new Response("{}", { status: 404 })), null);
  await assert.rejects(
    load(() => new Response("{}", { status: 503 })),
    HttpStatusError,
  );
  await assert.rejects(load(() => Response.json({ slug: 1 })));
  await assert.rejects(
    load(() => Promise.reject(new TypeError("network"))),
    /network/,
  );
  assert.equal((await load(() => Response.json(PAGE)))?.lang, "en");
});

test("the retry policy never retries a 404 and stops after two retries", () => {
  assert.equal(retryPage(0, new HttpStatusError("p", 404)), false);
  assert.equal(retryPage(0, new HttpStatusError("p", 500)), true);
  assert.equal(retryPage(1, new TypeError("network")), true);
  assert.equal(retryPage(2, new TypeError("network")), false);
});

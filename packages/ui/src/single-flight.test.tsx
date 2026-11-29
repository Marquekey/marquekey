import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToString } from "react-dom/server";
import { useSingleFlight } from "./single-flight.ts";

function capture() {
  let once: ReturnType<typeof useSingleFlight> | undefined;
  function Probe() {
    once = useSingleFlight();
    return null;
  }
  renderToString(<Probe />);
  assert.ok(once);
  return once;
}

test("a second call while the first is in flight is ignored", async () => {
  const once = capture();
  let calls = 0;
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  once(() => {
    calls += 1;
    return pending;
  });
  once(() => {
    calls += 1;
    return pending;
  });
  assert.equal(calls, 1);
  release();
  await pending;
  await Promise.resolve();
  await Promise.resolve();
  once(async () => {
    calls += 1;
  });
  assert.equal(calls, 2);
});

test("a failed run releases the guard", async () => {
  const once = capture();
  let calls = 0;
  once(() => Promise.reject(new Error("boom")));
  await new Promise((resolve) => setTimeout(resolve, 0));
  once(async () => {
    calls += 1;
  });
  assert.equal(calls, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelledReauth, createReauthQueue } from "./reauth.queue.ts";

test("two actions waiting for the reauthentication dialog resolve with one finish", async () => {
  const queue = createReauthQueue();
  const first = queue.wait();
  const second = queue.wait();
  queue.finish();
  await Promise.all([first, second]);
});

test("cancelling rejects every waiting action with an abort the forms do not show", async () => {
  const queue = createReauthQueue();
  const waiting = [queue.wait(), queue.wait()];
  queue.finish(cancelledReauth());
  for (const outcome of await Promise.allSettled(waiting)) {
    assert.equal(outcome.status, "rejected");
    assert.equal((outcome as PromiseRejectedResult).reason.name, "AbortError");
  }
});

test("the password typed in the dialog reaches every waiting action", async () => {
  const queue = createReauthQueue();
  const waiting = [queue.wait(), queue.wait()];
  queue.finish(undefined, "typed");
  assert.deepEqual(await Promise.all(waiting), ["typed", "typed"]);
});

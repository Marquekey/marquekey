import assert from "node:assert/strict";
import { test } from "node:test";
import { ME, render } from "../infra/testing.tsx";

const { SecondFactorSetup } = await import("./auth.second-factor-setup.tsx");

function setup(isDeferred: boolean) {
  return render(() => <SecondFactorSetup onSkip={() => undefined} />, {
    seed: (client) =>
      client.setQueryData(["me"], { ...ME, session: { ...ME.session, isSecondFactorDeferred: isDeferred } }),
  });
}

test("a session that can be postponed says test mode works without it and offers to do it later", () => {
  const html = setup(true);
  assert.match(html, /Test mode works without it/);
  assert.match(html, /Do it later and continue in test mode/);
});

test("a session that cannot be postponed gets no promise about test mode and no skip", () => {
  const html = setup(false);
  assert.doesNotMatch(html, /Test mode works without it/);
  assert.doesNotMatch(html, /Do it later/);
});

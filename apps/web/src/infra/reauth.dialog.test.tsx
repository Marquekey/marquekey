import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ME, render } from "./testing.tsx";

const { ReauthDialog } = await import("./reauth.dialog.tsx");

test("the password and the error typed in the confirm dialog live in its body, so cancelling forgets them", () => {
  const tree = ReauthDialog({
    open: true,
    isPasswordOnly: false,
    onDone: () => undefined,
    onCancel: () => undefined,
  }) as {
    props: { children: { type: unknown } };
  };
  assert.equal(typeof tree.props.children.type, "function");
  assert.equal((tree.props.children.type as { name: string }).name, "ReauthForm");
});

test("an action that sends the password itself asks only for the password, without passkey or SSO", () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(["me"], {
      ...ME,
      user: { ...ME.user, hasPasskey: true },
      session: { ...ME.session, ssoConnectionId: "sso_1" },
    });
    client.setQueryData(["auth-options"], { passkeysEnabled: true });
  };
  const dialog = (isPasswordOnly: boolean) => () => (
    <ReauthDialog open isPasswordOnly={isPasswordOnly} onDone={() => undefined} onCancel={() => undefined} />
  );
  const anyWay = render(dialog(false), { seed });
  assert.match(anyWay, /Use a passkey/);
  assert.match(anyWay, /Confirm with SSO/);
  const passwordOnly = render(dialog(true), { seed });
  assert.doesNotMatch(passwordOnly, /Use a passkey|Confirm with SSO/);
  assert.match(passwordOnly, /type="password"/);
});

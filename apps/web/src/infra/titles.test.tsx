import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "./testing.tsx";

const PAGES: [string, string, string][] = [
  ["../auth/auth.cli-login.page.tsx", "Sign in to the CLI", "the CLI sign-in"],
  ["../notifications/notifications.page.tsx", "Notifications", "the inbox"],
  ["../notifications/notifications.preferences.page.tsx", "Notification preferences", "the preferences"],
  ["../emails/emails.page.tsx", "Emails", "the emails page"],
];

for (const [path, title, name] of PAGES) {
  test(`${name} declares its title`, async () => {
    const { Page } = await import(path);
    assert.match(render(Page), new RegExp(`<title>${title}</title>`));
  });
}

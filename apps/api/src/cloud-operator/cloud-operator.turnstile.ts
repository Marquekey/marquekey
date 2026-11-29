import { instanceSecrets } from "@marquekey/db/instance";
import { eq } from "drizzle-orm";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import { TURNSTILE_SECRET } from "../cloud-signup/cloud-signup.service.ts";
import type { Deps, Session } from "../infra/context.ts";
import { instanceSetting } from "../infra/settings.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import { updateSettings } from "../settings/settings.service.ts";

const SITE_KEY = "signup.turnstileSiteKey";

export async function getTurnstile(deps: Deps) {
  await assertCloud(deps);
  const [secret] = await deps.db
    .select({ name: instanceSecrets.name })
    .from(instanceSecrets)
    .where(eq(instanceSecrets.name, TURNSTILE_SECRET));
  return { siteKey: await instanceSetting(deps.db, SITE_KEY), isConfigured: secret !== undefined };
}

export async function saveTurnstile(deps: Deps, session: Session, input: { siteKey: string; secret: string }) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  await updateSettings(
    deps,
    { scope: "instance", vendorId: null, actor: { type: "user", id: session.userId } },
    [{ name: SITE_KEY, value: input.siteKey }],
    "en",
  );
  await deps.db.transaction((tx) => writeInstanceSecret(tx, deps, TURNSTILE_SECRET, input.secret, deps.now()));
  return getTurnstile(deps);
}

export async function removeTurnstile(deps: Deps, session: Session) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  await deps.db.delete(instanceSecrets).where(eq(instanceSecrets.name, TURNSTILE_SECRET));
  return getTurnstile(deps);
}

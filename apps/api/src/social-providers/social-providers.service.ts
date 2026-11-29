import { SOCIAL_PROVIDERS, type SocialProvider, socialProviders } from "@marquekey/db/social-providers";
import { defineMessage } from "@marquekey/i18n";
import { eq } from "drizzle-orm";
import { recordUserEvent } from "../audit/audit.service.ts";
import { signInTurnstileSiteKey, signUpWithSocialProfile } from "../cloud-signup/cloud-signup.service.ts";
import type { Deps, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { assertOperatorReauthenticated, passkeyRelyingParty } from "../sessions/sessions.service.ts";
import { parseEmailAddress } from "../users/users.service.ts";

export interface SocialProfile {
  email?: string | null | undefined;
  emailVerified: boolean;
  name?: string | null | undefined;
}

export type SocialProfileResult =
  | { status: "accepted"; email: string; name: string }
  | { status: "rejected"; reason: "email_not_verified" | "signup_closed" };

const NAME_MAX = 100;

export async function acceptSocialProfile(
  deps: Deps,
  provider: SocialProvider,
  profile: SocialProfile,
  flow: { isLink: boolean; vendorName: unknown },
): Promise<SocialProfileResult> {
  const email = parseEmailAddress(profile.email ?? "");
  if (!email || !profile.emailVerified) {
    deps.log("auth.login.failed", { method: provider, reason: "email_not_verified" });
    return { status: "rejected", reason: "email_not_verified" };
  }
  const name = (profile.name ?? "").trim().slice(0, NAME_MAX) || email.slice(0, email.indexOf("@"));
  if (flow.isLink) {
    return { status: "accepted", email, name };
  }
  const vendorName = typeof flow.vendorName === "string" ? flow.vendorName.trim().slice(0, NAME_MAX) : "";
  const outcome = await signUpWithSocialProfile(deps, { provider, email, name, vendorName: vendorName || null });
  if (outcome === "closed") {
    deps.log("auth.login.failed", { method: provider, reason: "signup_closed" });
    return { status: "rejected", reason: "signup_closed" };
  }
  return { status: "accepted", email, name };
}

export interface SocialCredentials {
  clientId: string;
  clientSecret: string;
}

function secretContext(provider: SocialProvider): string {
  return `social_providers:${provider}`;
}

export async function readSocialCredentials(
  deps: Pick<Deps, "db" | "secrets">,
): Promise<Partial<Record<SocialProvider, SocialCredentials>>> {
  const rows = await deps.db.select().from(socialProviders);
  const credentials: Partial<Record<SocialProvider, SocialCredentials>> = {};
  for (const row of rows) {
    credentials[row.provider] = {
      clientId: row.clientId,
      clientSecret: await deps.secrets.open(deps.db, "instance", row.clientSecretEnc, secretContext(row.provider)),
    };
  }
  return credentials;
}

function providerView(deps: Deps, provider: SocialProvider, row: typeof socialProviders.$inferSelect | undefined) {
  return {
    provider,
    clientId: row?.clientId ?? null,
    isConfigured: Boolean(row),
    redirectUrl: `${deps.config.MARQUEKEY_PUBLIC_URL}/v1/auth/callback/${provider}`,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function listSocialProviders(deps: Deps) {
  const rows = await deps.db.select().from(socialProviders);
  return {
    nextCursor: null,
    data: SOCIAL_PROVIDERS.map((provider) =>
      providerView(
        deps,
        provider,
        rows.find((row) => row.provider === provider),
      ),
    ),
  };
}

export async function updateSocialProvider(
  deps: Deps,
  session: Session,
  provider: SocialProvider,
  input: { clientId: string; clientSecret?: string | undefined },
) {
  await assertOperatorReauthenticated(deps, session);
  const sealed = input.clientSecret
    ? await deps.secrets.seal(deps.db, "instance", input.clientSecret, secretContext(provider))
    : null;
  const row = await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(socialProviders)
      .where(eq(socialProviders.provider, provider))
      .for("update");
    const clientSecretEnc = sealed ?? current?.clientSecretEnc;
    if (!clientSecretEnc) {
      throw new AppError(
        "invalid_request",
        defineMessage("clientSecret: enter the client secret of the OAuth app"),
        {},
        { setting: "clientSecret" },
      );
    }
    const [saved] = await tx
      .insert(socialProviders)
      .values({ provider, clientId: input.clientId, clientSecretEnc, updatedAt: deps.now() })
      .onConflictDoUpdate({
        target: socialProviders.provider,
        set: { clientId: input.clientId, clientSecretEnc, updatedAt: deps.now() },
      })
      .returning();
    await recordUserEvent(tx, session.userId, "social_provider.updated", deps.now(), {
      provider,
      secretChanged: sealed !== null,
    });
    return saved;
  });
  return providerView(deps, provider, row);
}

export async function removeSocialProvider(deps: Deps, session: Session, provider: SocialProvider) {
  await assertOperatorReauthenticated(deps, session);
  await deps.db.transaction(async (tx) => {
    await tx.delete(socialProviders).where(eq(socialProviders.provider, provider));
    await recordUserEvent(tx, session.userId, "social_provider.updated", deps.now(), { provider, removed: true });
  });
  return providerView(deps, provider, undefined);
}

export async function authOptions(deps: Deps) {
  const settings = await readSettings(deps.db, ["auth.passkeysEnabled", "auth.passwordMinLength"]);
  const rows = await deps.db.select({ provider: socialProviders.provider }).from(socialProviders);
  return {
    passkeysEnabled: settings["auth.passkeysEnabled"] && passkeyRelyingParty(deps.config.MARQUEKEY_PUBLIC_URL) !== null,
    socialProviders: rows.map((row) => row.provider).sort(),
    credentialRules: { minLength: settings["auth.passwordMinLength"] },
    turnstileSiteKey: await signInTurnstileSiteKey(deps),
    isCloud: (await instanceSetting(deps.db, "instance.profile")) === "cloud",
  };
}

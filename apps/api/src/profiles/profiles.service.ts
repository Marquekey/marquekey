import { instanceSettings } from "@marquekey/db/settings";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { eq, inArray, sql } from "drizzle-orm";
import { seedCloudPlans } from "../cloud-plans/cloud-plans.service.ts";
import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { seedInstanceSettings } from "../settings/settings.service.ts";
import { PROFILE_KEY_LIST, PROFILES, type ProfileName } from "./profiles.defaults.ts";
import { seedDatabaseRoles } from "./profiles.roles.ts";

const PROFILE_LOCK = 801_107;

export async function seedProfile(deps: BaseDeps, profile: ProfileName): Promise<string[]> {
  const at = deps.now();
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${PROFILE_LOCK})`);
    const current = await instanceSetting(tx, "instance.profile");
    if (current !== profile) {
      const [operator] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.isInstanceOperator, true))
        .limit(1);
      if (operator) {
        throw new AppError(
          "setup_completed",
          defineMessage("the instance already runs with the {current} profile and has its owner"),
          { current },
        );
      }
    }
    const stored = new Set(
      (
        await tx
          .select({ key: instanceSettings.key })
          .from(instanceSettings)
          .where(inArray(instanceSettings.key, [...PROFILE_KEY_LIST]))
      ).map((row) => row.key),
    );
    const values = new Map<string, unknown>(
      PROFILE_KEY_LIST.filter((key) => key === "instance.profile" || !stored.has(key)).map((key) => [
        key,
        PROFILES[profile][key],
      ]),
    );
    if (profile === "cloud") {
      await seedDatabaseRoles(tx, deps.config);
    }
    const written = await seedInstanceSettings(tx, values, at);
    const plans = profile === "cloud" ? await seedCloudPlans(tx, at) : [];
    return [...written, ...plans.map((key) => `cloud plan ${key}`)];
  });
}

import { randomBytes } from "node:crypto";
import type { Db } from "@marquekey/db";
import { readReleaseOrigin } from "../instance-updates/instance-updates.origin.ts";
import { OFFICIAL_RELEASE_TRUST } from "../instance-updates/instance-updates.verify.ts";
import { requestLogSink } from "../request-logs/request-logs.service.ts";
import { createAuthRuntime } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Deps } from "./context.ts";
import { KeyEncryptionKeys, SecretBox } from "./crypto.ts";
import { pgTools } from "./database-dump.ts";
import { publicDnsNetwork } from "./dns.ts";
import { jsonLog } from "./logger.ts";
import { smtpTransport } from "./mail-transport.ts";
import { createOutboundHttp, outboundLimits, publicOutboundNetwork } from "./outbound-http.ts";
import { httpProviders } from "./providers.ts";
import { httpStripe, STRIPE_BASES } from "./stripe.ts";

type Overrides = Partial<
  Pick<
    Deps,
    | "now"
    | "socketIp"
    | "dns"
    | "randomBytes"
    | "log"
    | "requestLog"
    | "outbound"
    | "stripe"
    | "providers"
    | "mail"
    | "backups"
    | "updates"
    | "exports"
    | "listen"
    | "rowLevelSecurity"
    | "owner"
  >
>;

const unwiredListen: Deps["listen"] = () => Promise.reject(new Error("this process does not listen to the database"));

export const BACKUP_DIRECTORY = "/var/lib/marquekey/backups";
export const EXPORT_DIRECTORY = "/var/lib/marquekey/exports";
export const UPDATE_DIRECTORY = "/var/lib/marquekey/update";
export const ARTIFACT_DIRECTORY = "/var/lib/marquekey/artifacts";

export function createDeps(config: Config, db: Db, overrides: Overrides = {}): Deps {
  const now = overrides.now ?? (() => new Date());
  const outbound =
    overrides.outbound ??
    createOutboundHttp(
      publicOutboundNetwork({
        blockedAddresses: () => [],
        plainHttpAllowlist: [],
        limits: () => outboundLimits(db),
      }),
    );
  const base = {
    db,
    config,
    now,
    secrets: new SecretBox(new KeyEncryptionKeys(config.MARQUEKEY_KEK, config.MARQUEKEY_KEK_PREVIOUS), now),
    dns: publicDnsNetwork(),
    randomBytes,
    log: jsonLog((line) => console.error(line), now),
    requestLog: requestLogSink(db),
    outbound,
    stripe: httpStripe(outbound, STRIPE_BASES),
    providers: httpProviders(outbound),
    mail: smtpTransport,
    backups: { directory: BACKUP_DIRECTORY, dumper: pgTools },
    updates: { directory: UPDATE_DIRECTORY, trust: OFFICIAL_RELEASE_TRUST, origin: readReleaseOrigin() },
    exports: { directory: EXPORT_DIRECTORY },
    artifacts: { directory: ARTIFACT_DIRECTORY },
    listen: unwiredListen,
    ...overrides,
  };
  return { ...base, auth: createAuthRuntime(base) };
}

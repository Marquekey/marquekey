import { productHosts } from "@marquekey/db/product-hosts";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { normalizeHostname } from "../infra/dns.ts";
import { timingSafeEqual } from "../infra/encoding.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { servingBrandDomain } from "../infra/host-routing.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { readInstanceSecret, writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";

export const TLS_ASK_SECRET = "tls_allowed";
export const INTERNAL_HEADER = "marquekey-internal";
const MAX_DOMAIN_LENGTH = 253;

export async function storeTlsAskSecret(deps: Pick<Deps, "db" | "secrets" | "now">, secret: string) {
  const minLength = await instanceSetting(deps.db, "security.tlsAskSecretMinLength");
  if (secret.length < minLength) {
    throw new AppError("invalid_request", defineMessage("the secret needs at least {minLength} characters"), {
      minLength,
    });
  }
  await deps.db.transaction((tx) => writeInstanceSecret(tx, deps, TLS_ASK_SECRET, secret, deps.now()));
}

async function throttle(deps: Deps, ip: string) {
  const limit = await perMinute(deps.db, "rateLimit.tlsAllowedPerIpPerMinute");
  try {
    await enforceRateLimit(deps.db, `tls-allowed:ip:${rateLimitAddress(ip)}`, limit, deps.now());
  } catch (error) {
    throw error instanceof AppError && error.code === "rate_limited" ? notFound("route") : error;
  }
}

export async function checkTlsAllowed(deps: Deps, ip: string, presented: string | undefined, domain: string) {
  await throttle(deps, ip);
  const secret = await readInstanceSecret(deps.db, deps, TLS_ASK_SECRET);
  if (!secret || presented === undefined || !timingSafeEqual(presented, secret) || domain.length > MAX_DOMAIN_LENGTH) {
    throw notFound("route");
  }
  const hostname = normalizeHostname(domain);
  const [host] = await deps.db
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(
      and(eq(productHosts.host, hostname), isNotNull(productHosts.verifiedAt), ne(productHosts.source, "external")),
    )
    .limit(1);
  if (!host && !(await servingBrandDomain(deps.db, hostname, deps.now()))) {
    throw notFound("route");
  }
  return { allowed: true as const };
}

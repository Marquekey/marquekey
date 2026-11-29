import type { siemDestinations } from "@marquekey/db/enterprise/siem";
import type { Deps } from "../../infra/context.ts";
import { SecretUnavailableError } from "../../infra/crypto.ts";
import { failureOf } from "../../infra/errors.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { readSettings } from "../../infra/settings.ts";
import { SIEM_PROVIDER_ADAPTERS, type SiemDocument } from "./siem.providers.ts";

export type SiemDestinationRow = typeof siemDestinations.$inferSelect;

export type SiemFailure =
  | `http_${number}`
  | "address_not_allowed"
  | "unreachable"
  | "invalid_response"
  | "rejected"
  | "secret_unavailable"
  | "internal_error";

export interface SiemOutcome {
  status: number | null;
  error: SiemFailure | null;
}

const RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

export function siemSecretAad(row: Pick<SiemDestinationRow, "id" | "vendorId">): string {
  return `siem:${row.vendorId}:${row.id}`;
}

export async function openSiemSecrets(
  deps: Pick<Deps, "db" | "secrets">,
  row: Pick<SiemDestinationRow, "id" | "vendorId" | "secretEnc">,
): Promise<Record<string, string | undefined>> {
  const plain = await deps.secrets.open(deps.db, { vendorId: row.vendorId }, row.secretEnc, siemSecretAad(row));
  return JSON.parse(plain) as Record<string, string | undefined>;
}

export async function sendDocuments(
  deps: Deps,
  row: SiemDestinationRow,
  documents: SiemDocument[],
): Promise<SiemOutcome> {
  const settings = await readSettings(deps.db, ["webhooks.timeoutSeconds", "webhooks.allowPrivateTargets"]);
  const adapter = SIEM_PROVIDER_ADAPTERS[row.provider];
  try {
    const secrets = await openSiemSecrets(deps, row);
    const request = adapter.build(row.config as Record<string, string | undefined>, secrets, documents, deps.now());
    const response = await deps.outbound.fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "manual",
      timeoutMs: settings["webhooks.timeoutSeconds"] * 1000,
      maxBytes: RESPONSE_MAX_BYTES,
      allowPrivate: settings["webhooks.allowPrivateTargets"],
      allowHttp: settings["webhooks.allowPrivateTargets"],
    });
    if (response.status < 200 || response.status >= 300) {
      return { status: response.status, error: `http_${response.status}` };
    }
    if (adapter.rejects?.(await response.text())) {
      return { status: response.status, error: "rejected" };
    }
    return { status: response.status, error: null };
  } catch (error) {
    if (error instanceof OutboundError) {
      return { status: null, error: error.code };
    }
    if (error instanceof SecretUnavailableError) {
      return { status: null, error: "secret_unavailable" };
    }
    deps.log("siem.send_failed", { destinationId: row.id, ...failureOf(error) });
    return { status: null, error: "internal_error" };
  }
}

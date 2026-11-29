import { artifactStorage } from "@marquekey/db/artifacts";
import { chatIntegrations } from "@marquekey/db/chat-integrations";
import { dataExports } from "@marquekey/db/cloud-data";
import { domainCertificates } from "@marquekey/db/cloud-domains";
import { devListenSecrets } from "@marquekey/db/dev-listen";
import { emailSenders } from "@marquekey/db/email-templates";
import { emailOutbox } from "@marquekey/db/emails";
import { auditExportParts } from "@marquekey/db/enterprise/audit";
import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { kmsKeys } from "@marquekey/db/enterprise/kms";
import { reportRuns } from "@marquekey/db/enterprise/reports";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { siemDestinations } from "@marquekey/db/enterprise/siem";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { idempotencyKeys } from "@marquekey/db/idempotency";
import { paymentProviders } from "@marquekey/db/providers";
import { resellerExchange } from "@marquekey/db/reseller-exchange";
import { resellers } from "@marquekey/db/resellers";
import { simulatorRuns } from "@marquekey/db/simulator";
import { storeSocialProviders } from "@marquekey/db/store-users";
import { stripeConnections } from "@marquekey/db/stripe";
import { issuerKeys, roots } from "@marquekey/db/trust";
import { webhooks } from "@marquekey/db/webhooks";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { artifactStorageAad } from "../../../artifacts/artifacts.storage.ts";
import { certificateKeyAad } from "../../../certificates/certificates.service.ts";
import { chatUrlAad } from "../../../chat-integrations/chat-integrations.send.ts";
import { exportKeyAad } from "../../../cloud-data/cloud-data.service.ts";
import { secretAad as listenSecretAad } from "../../../dev-listen/dev-listen.service.ts";
import { outboxAad } from "../../../emails/emails.queue.ts";
import { passwordAad } from "../../../emails/emails.send.ts";
import { scopeOf } from "../../../infra/context.ts";
import { idempotencyAad } from "../../../infra/idempotency.ts";
import { providerSecretAad } from "../../../providers/providers.service.ts";
import { exchangeTokenAad } from "../../../reseller-exchange/reseller-exchange.service.ts";
import { keyAad } from "../../../simulator/simulator.service.ts";
import { secretAad as storeSocialSecretAad } from "../../../store-social-providers/store-social-providers.service.ts";
import { connectionSecretAad } from "../../../stripe-connections/stripe-connections.service.ts";
import { distributionIssuerAad, issuerKeyAad, resellerIssuerAad, rootAad } from "../../../trust/trust.service.ts";
import { webhookSecretAad } from "../../../webhooks/webhooks.service.ts";
import { auditExportPartAad } from "../../audit/audit.exports.ts";
import { reportPullKeyAad } from "../../emission-reports/emission-reports.service.ts";
import { kmsCredentialsAad } from "../../kms/kms.signer.ts";
import { reportRunAad } from "../../reports/reports.runs.ts";
import { siemSecretAad } from "../../siem/siem.send.ts";
import { ssoSecretAad } from "../../sso/sso.service.ts";

export type SealedRow = Record<string, unknown>;

export interface SealedColumn {
  name: string;
  table: PgTable;
  field: string;
  value: PgColumn;
  vendorId: PgColumn;
  key: readonly { field: string; column: PgColumn }[];
  aad: (row: SealedRow) => string;
}

type Field<T extends PgTable> = keyof T["$inferSelect"] & string;

function sealedColumn<T extends PgTable>(
  table: T,
  field: Field<T>,
  key: readonly Field<T>[],
  aad: (row: T["$inferSelect"]) => string,
): SealedColumn {
  const columns: Record<string, PgColumn> = getTableColumns(table);
  const columnOf = (name: string) => {
    const column = columns[name];
    if (!column) {
      throw new Error(`${getTableName(table)} has no column ${name}`);
    }
    return column;
  };
  const value = columnOf(field);
  return {
    name: `${getTableName(table)}.${value.name}`,
    table,
    field,
    value,
    vendorId: columnOf("vendorId"),
    key: key.map((name) => ({ field: name, column: columnOf(name) })),
    aad: (row) => aad(row as T["$inferSelect"]),
  };
}

export const SEALED_COLUMNS: readonly SealedColumn[] = [
  sealedColumn(idempotencyKeys, "response", ["vendorId", "mode", "credential", "key"], idempotencyAad),
  sealedColumn(emailOutbox, "payloadEnc", ["id"], (row) => outboxAad(row.id)),
  sealedColumn(emailSenders, "passwordEnc", ["vendorId"], (row) => passwordAad(row.vendorId)),
  sealedColumn(roots, "privateKeyEnc", ["id"], (row) => rootAad(scopeOf(row), row.id)),
  sealedColumn(distributionIssuers, "privateKeyEnc", ["vendorId", "productId", "mode", "kid"], (row) =>
    distributionIssuerAad(scopeOf(row), row.kid),
  ),
  sealedColumn(issuerKeys, "privateKeyEnc", ["vendorId", "productId", "mode", "kid"], (row) =>
    issuerKeyAad(scopeOf(row), row.kid),
  ),
  sealedColumn(resellerIssuers, "privateKeyEnc", ["vendorId", "productId", "mode", "kid"], (row) =>
    resellerIssuerAad(scopeOf(row), row.kid),
  ),
  sealedColumn(kmsKeys, "credentialsEnc", ["id"], (row) => kmsCredentialsAad(row)),
  sealedColumn(resellers, "reportPullKeyEnc", ["id"], (row) => reportPullKeyAad(scopeOf(row), row.id)),
  sealedColumn(resellerExchange, "tokenEnc", ["vendorId", "productId", "mode"], (row) =>
    exchangeTokenAad(scopeOf(row)),
  ),
  sealedColumn(chatIntegrations, "urlEnc", ["id"], chatUrlAad),
  sealedColumn(webhooks, "secretEnc", ["id"], (row) => webhookSecretAad(row)),
  sealedColumn(webhooks, "previousSecretEnc", ["id"], (row) => webhookSecretAad(row, true)),
  sealedColumn(devListenSecrets, "secretEnc", ["vendorId", "mode", "credentialKind", "credentialId"], (row) =>
    listenSecretAad(row.vendorId, row.mode, { kind: row.credentialKind, id: row.credentialId }),
  ),
  sealedColumn(simulatorRuns, "licenseKeyEnc", ["id"], keyAad),
  sealedColumn(stripeConnections, "secretEnc", ["id"], (row) => connectionSecretAad(row, "key")),
  sealedColumn(stripeConnections, "webhookSecretEnc", ["id"], (row) => connectionSecretAad(row, "webhook")),
  sealedColumn(paymentProviders, "apiKeyEnc", ["id"], (row) => providerSecretAad(row, "key")),
  sealedColumn(paymentProviders, "webhookSecretEnc", ["id"], (row) => providerSecretAad(row, "webhook")),
  sealedColumn(storeSocialProviders, "clientSecretEnc", ["vendorId", "provider"], (row) =>
    storeSocialSecretAad(row.vendorId, row.provider),
  ),
  sealedColumn(domainCertificates, "keyEnc", ["id"], certificateKeyAad),
  sealedColumn(dataExports, "keyEnc", ["id"], (row) => exportKeyAad(row.id)),
  sealedColumn(auditExportParts, "bytesEnc", ["auditExportId", "seq"], auditExportPartAad),
  sealedColumn(reportRuns, "bytesEnc", ["id"], reportRunAad),
  sealedColumn(artifactStorage, "credentialsEnc", ["vendorId"], (row) => artifactStorageAad(row.vendorId)),
  sealedColumn(siemDestinations, "secretEnc", ["id"], siemSecretAad),
  sealedColumn(ssoConnections, "secretsEnc", ["id"], ssoSecretAad),
];

import { z } from "@hono/zod-openapi";
import {
  INSTANCE_BACKUP_COPY_STATUSES,
  INSTANCE_BACKUP_STATUSES,
  INSTANCE_BACKUP_TRIGGERS,
  INSTANCE_BACKUP_WARNINGS,
} from "@marquekey/db/instance-backups";
import { currentSession, requireOperator, requireOperatorOrToken } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  EXAMPLE_RECIPIENT,
  isClassicAgeKey,
  NOT_CLASSIC_AGE_KEY,
  RECIPIENT_FORMAT,
  RECIPIENT_LENGTH,
} from "./instance-backups.age.ts";
import { setBackupDestinations } from "./instance-backups.destinations.ts";
import { getRecoveryKey, setRecoveryKey } from "./instance-backups.keys.ts";
import { confirmTrustReview, getPendingRestore } from "./instance-backups.restore.ts";
import { backupSummary, listBackups, readBackupManifest, requestBackup } from "./instance-backups.service.ts";

const InstanceBackup = z
  .object({
    id: z.string(),
    trigger: z.enum(INSTANCE_BACKUP_TRIGGERS),
    status: z.enum(INSTANCE_BACKUP_STATUSES),
    warning: z.enum(INSTANCE_BACKUP_WARNINGS).nullable(),
    version: z.string(),
    recoveryKeyFingerprint: z.string().nullable(),
    isFromRetiredKey: z.boolean(),
    sizeBytes: z.number().int().nullable(),
    hasLocalCopy: z.boolean(),
    failureCode: z.string().nullable(),
    failureMessage: z.string().nullable(),
    queuedAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    copies: z.array(
      z.object({
        destinationId: z.string(),
        destinationName: z.string().nullable(),
        status: z.enum(INSTANCE_BACKUP_COPY_STATUSES),
        attempts: z.number().int(),
        failureMessage: z.string().nullable(),
        finishedAt: z.string().nullable(),
      }),
    ),
  })
  .openapi("InstanceBackup");

const RecoveryKey = z
  .object({
    id: z.string().nullable(),
    recipient: z.string().nullable(),
    fingerprint: z.string().nullable(),
    createdAt: z.string().nullable(),
    hasRetired: z.boolean(),
  })
  .openapi("RecoveryKey");

const PendingRestore = z
  .object({
    restore: z
      .object({ id: z.string(), backupId: z.string(), backupCreatedAt: z.string(), restoredAt: z.string() })
      .nullable(),
  })
  .openapi("PendingRestore");

const list = defineRoute({
  method: "get",
  path: "/v1/backups",
  operationId: "instanceBackups.list",
  policy: requireOperatorOrToken,
  request: { query: PageQuery },
  responses: { 200: json(page(InstanceBackup)), ...problemResponses },
});

const summary = defineRoute({
  method: "get",
  path: "/v1/backups/summary",
  operationId: "instanceBackups.summary",
  policy: requireOperatorOrToken,
  responses: {
    200: json(
      z
        .object({
          hasRecoveryKey: z.boolean(),
          isBackingUp: z.boolean(),
          schedule: z.string(),
          retentionCount: z.number().int(),
          nextRunAt: z.string().nullable(),
          lastBackupAt: z.string().nullable(),
          destinationIds: z.array(z.string()),
        })
        .openapi("InstanceBackupSummary"),
    ),
    ...problemResponses,
  },
});

const create = defineRoute({
  method: "post",
  path: "/v1/backups",
  operationId: "instanceBackups.create",
  policy: requireOperator,
  responses: { 201: json(InstanceBackup), ...problemResponses },
});

const getKey = defineRoute({
  method: "get",
  path: "/v1/recovery-key",
  operationId: "recoveryKey.get",
  policy: requireOperatorOrToken,
  responses: { 200: json(RecoveryKey), ...problemResponses },
});

const setKey = defineRoute({
  method: "put",
  path: "/v1/recovery-key",
  operationId: "recoveryKey.set",
  policy: requireOperator,
  secrets: ["manifestKey"],
  request: body(
    z
      .strictObject({
        recipient: z
          .string()
          .length(RECIPIENT_LENGTH)
          .regex(RECIPIENT_FORMAT)
          .refine((value) => !isClassicAgeKey(value), NOT_CLASSIC_AGE_KEY),
        manifestKey: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .openapi("RecoveryKeyInput", { example: { recipient: EXAMPLE_RECIPIENT, manifestKey: "0".repeat(64) } }),
  ),
  responses: { 200: json(RecoveryKey), ...problemResponses },
});

const pendingRestore = defineRoute({
  method: "get",
  path: "/v1/restores/pending",
  operationId: "restores.pending",
  policy: requireOperatorOrToken,
  responses: { 200: json(PendingRestore), ...problemResponses },
});

const reviewTrust = defineRoute({
  method: "post",
  path: "/v1/restores/{id}/trust-review",
  operationId: "restores.reviewTrust",
  policy: requireOperator,
  request: { params: IdParam },
  responses: { 200: json(PendingRestore), ...problemResponses },
});

const destinations = defineRoute({
  method: "put",
  path: "/v1/backups/destinations",
  operationId: "instanceBackups.setDestinations",
  policy: requireOperator,
  request: body(
    z.strictObject({ destinationIds: z.array(idSchema()).max(10) }).openapi("InstanceBackupDestinationsInput"),
  ),
  responses: { 200: json(z.object({ destinationIds: z.array(z.string()) })), ...problemResponses },
});

const manifest = defineRoute({
  method: "get",
  path: "/v1/backups/{id}/manifest",
  operationId: "instanceBackups.manifest",
  policy: requireOperatorOrToken,
  request: { params: IdParam },
  responses: {
    200: json(z.object({ id: z.string(), manifest: z.string() }).openapi("InstanceBackupManifest")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(destinations, async (c) =>
    c.json(await setBackupDestinations(c.var.deps, currentSession(c), c.req.valid("json").destinationIds), 200),
  );
  app.openapi(manifest, async (c) => c.json(await readBackupManifest(c.var.deps, c.req.valid("param").id), 200));
  app.openapi(list, async (c) => c.json(await listBackups(c.var.deps, c.req.valid("query")), 200));
  app.openapi(summary, async (c) => c.json(await backupSummary(c.var.deps), 200));
  app.openapi(create, async (c) => c.json(await requestBackup(c.var.deps, currentSession(c)), 201));
  app.openapi(getKey, async (c) => c.json(await getRecoveryKey(c.var.deps), 200));
  app.openapi(setKey, async (c) =>
    c.json(await setRecoveryKey(c.var.deps, currentSession(c), c.req.valid("json")), 200),
  );
  app.openapi(pendingRestore, async (c) => c.json(await getPendingRestore(c.var.deps), 200));
  app.openapi(reviewTrust, async (c) =>
    c.json(await confirmTrustReview(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
}

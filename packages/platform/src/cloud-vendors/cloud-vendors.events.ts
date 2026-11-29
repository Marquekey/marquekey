import { z } from "zod";
import { defineEvents } from "../entries.ts";

const standing = z.enum(["active", "read_only", "restricted", "suspended", "moving", "deleting", "deleted"]);
const suspensionReason = z.enum(["abuse", "legal"]);

export const EVENTS = defineEvents(
  "05",
  {
    webhook: [],
    internal: [
      "vendor.read_only",
      "vendor.restricted",
      "vendor.reactivated",
      "vendor.suspended",
      "vendor.unsuspended",
      "operator.action",
      "support_access.requested",
      "support_access.approved",
      "support_access.viewed",
      "support_access.revoked",
    ],
  },
  {
    "vendor.read_only": z.strictObject({ from: standing, pastDueSince: z.iso.datetime() }),
    "vendor.restricted": z.strictObject({ from: standing }),
    "vendor.reactivated": z.strictObject({ from: standing }),
    "vendor.suspended": z.strictObject({
      reason: suspensionReason,
      blockInstances: z.boolean(),
      isUpdate: z.boolean(),
    }),
    "vendor.unsuspended": z.strictObject({ reason: suspensionReason, status: standing }),
    "support_access.requested": z.strictObject({
      grantId: z.string(),
      reason: z.string().max(500),
      durationHours: z.number().int().positive(),
    }),
    "support_access.approved": z.strictObject({ grantId: z.string(), expiresAt: z.iso.datetime() }),
    "support_access.viewed": z.strictObject({
      grantId: z.string(),
      resource: z.string().max(40),
      hour: z.string().max(20),
    }),
    "support_access.revoked": z.strictObject({
      grantId: z.string(),
      by: z.enum(["owner", "operator", "expiry"]),
      wasApproved: z.boolean(),
    }),
    "operator.action": z.looseObject({ action: z.string().max(60), vendorId: z.string() }),
  },
);

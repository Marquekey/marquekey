import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Cloud");
const SIGNUP = defineMessage("Sign-up");
const BILLING = defineMessage("Billing of vendors");

const CIDR = z.union([z.cidrv4(), z.cidrv6()]);
const DOMAIN = z
  .string()
  .max(200)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

export const SETTINGS = {
  "signup.enabled": defineSetting("05", "instance", z.boolean(), false, {
    label: defineMessage("Anyone can sign up"),
    group: SIGNUP,
    readOnly: true,
  }),
  "signup.rateLimits": defineSetting(
    "05",
    "instance",
    z.strictObject({
      perIpPerHour: intRange(1, 50),
      perEmailDomainPerDay: intRange(1, 200),
    }),
    { perIpPerHour: 5, perEmailDomainPerDay: 20 },
    { label: defineMessage("Sign-up attempts per IP each hour and per email domain each day"), group: SIGNUP },
  ),
  "signup.unverifiedExpireHours": defineSetting("05", "instance", intRange(24, 168), 48, {
    label: defineMessage("Delete accounts that do not verify their email after"),
    group: SIGNUP,
  }),
  "signup.blockedEmailDomains": defineSetting("05", "instance", z.array(z.string().min(3).max(253)).max(10_000), [], {
    label: defineMessage("Email domains that cannot sign up"),
    group: SIGNUP,
  }),
  "signup.turnstileSiteKey": defineSetting("05", "instance", z.string().min(1).max(200).nullable(), null, {
    label: defineMessage("Turnstile site key"),
    group: SIGNUP,
  }),
  "cloud.plans.enforced": defineSetting("05", "instance", z.boolean(), false, {
    label: defineMessage("Vendors are bound to the limits of their plan"),
    group: GROUP,
    readOnly: true,
  }),
  "cloud.activeLicenses.windowDays": defineSetting("05", "instance", intRange(30, 180), 90, {
    label: defineMessage("A license is active if it was seen in the last"),
    group: GROUP,
  }),
  "cloud.overLimit.noticePercents": defineSetting(
    "05",
    "instance",
    z.array(z.number().int().min(50).max(100)).min(1).max(3),
    [80, 100],
    { label: defineMessage("Warn the vendor when the plan usage reaches (%)"), group: GROUP },
  ),
  "cloud.overLimit.graceDays": defineSetting("05", "instance", intRange(7, 60), 30, {
    label: defineMessage("Days over the plan limit before new live licenses stop"),
    group: GROUP,
  }),
  "cloud.deletion.graceDays": defineSetting("05", "instance", intRange(7, 60), 30, {
    label: defineMessage("Days a vendor can cancel its deletion"),
    group: GROUP,
  }),
  "cloud.deletion.instanceRefreshDays": defineSetting("05", "instance", intRange(30, 365), 180, {
    label: defineMessage("Days the host of a deleted vendor stays reserved"),
    group: GROUP,
  }),
  "cloud.deletion.purgeBatchSize": defineSetting("05", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Rows deleted per batch when a deleted vendor is purged"),
    group: GROUP,
  }),
  "cloud.deletion.purgeBatchesPerRun": defineSetting("05", "instance", intRange(1, 1_000), 50, {
    label: defineMessage("Batches of a vendor purge per run of the job"),
    group: GROUP,
  }),
  "cloud.exports.retentionDays": defineSetting("05", "instance", intRange(1, 30), 7, {
    label: defineMessage("Keep data exports for"),
    group: GROUP,
  }),
  "cloud.data.destinationId": defineSetting(
    "05",
    "instance",
    z
      .string()
      .regex(/^dst_[0-9A-Za-z]{26}$/)
      .nullable(),
    null,
    {
      label: defineMessage("Storage destination of exports and imports"),
      group: GROUP,
      readOnly: true,
    },
  ),
  "cloud.kek.rotationDays": defineSetting("05", "instance", intRange(90, 730), 365, {
    label: defineMessage("Rotate the data key of each vendor every"),
    group: GROUP,
  }),
  "cloud.kek.dekCacheSeconds": defineSetting("05", "instance", intRange(60, 3_600), 600, {
    label: defineMessage("Keep a vendor data key in memory for"),
    group: GROUP,
  }),
  "cloud.vendorHostDomain": defineSetting("05", "instance", DOMAIN.nullable(), null, {
    label: defineMessage("Domain whose subdomains serve each vendor"),
    group: GROUP,
  }),
  "cloud.regionKey": defineSetting(
    "05",
    "instance",
    z
      .string()
      .max(40)
      .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
    "eu-central",
    { label: defineMessage("Region of the vendors of this cloud"), group: GROUP },
  ),
  "cloud.slug.editableDays": defineSetting("05", "instance", intRange(0, 30), 7, {
    label: defineMessage("Days a new vendor can still change its slug"),
    group: GROUP,
  }),
  "cloud.snapshots.retentionMonths": defineSetting("05", "instance", intRange(13, 60), 25, {
    label: defineMessage("Keep daily active license counts for (months)"),
    group: GROUP,
  }),
  "cloud.backups.retentionDays": defineSetting("05", "instance", intRange(7, 90), 30, {
    label: defineMessage("Keep managed backups for"),
    group: GROUP,
  }),
  "cloud.edge.allowedCidrs": defineSetting("05", "instance", z.array(CIDR).max(256), [], {
    label: defineMessage("Addresses allowed to ask the API for a certificate"),
    group: GROUP,
  }),
  "billing.dunning.readOnlyAfterDays": defineSetting("05", "instance", intRange(3, 14), 7, {
    label: defineMessage("Days unpaid before the vendor configuration is read-only"),
    group: BILLING,
  }),
  "billing.dunning.cancelAfterDays": defineSetting("05", "instance", intRange(7, 30), 14, {
    label: defineMessage("Days unpaid before the subscription is canceled"),
    group: BILLING,
  }),
  "billing.planEdit.noticeDays": defineSetting("05", "instance", intRange(7, 90), 30, {
    label: defineMessage("Days of notice before a plan edit applies"),
    group: BILLING,
  }),
  "billing.platformEvents.retentionDays": defineSetting("05", "instance", intRange(30, 365), 90, {
    label: defineMessage("Keep processed billing events for"),
    group: BILLING,
  }),
  "billing.incompleteRetryDays": defineSetting("05", "instance", intRange(1, 7), 1, {
    label: defineMessage("Days before an incomplete subscription is checked again with Stripe"),
    group: BILLING,
  }),
  "cloud.costs.snapshotWindowDays": defineSetting("05", "instance", intRange(7, 90), 31, {
    label: defineMessage("Days of cost snapshots used for the real cost report"),
    group: GROUP,
  }),
  "support.access.maxHours": defineSetting("05", "instance", intRange(1, 24), 8, {
    label: defineMessage("Longest support access a vendor can grant (hours)"),
    group: GROUP,
  }),
} as const;

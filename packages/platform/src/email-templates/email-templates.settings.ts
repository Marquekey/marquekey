import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Emails");

export const SETTINGS = {
  "emails.testModeDelivery": defineSetting("03", "vendor", z.enum(["members_only", "capture_only"]), "members_only", {
    label: defineMessage("Delivery of customer emails in test mode"),
    group: GROUP,
  }),
  "emails.limitReachedToCustomers": defineSetting("03", "vendor", z.boolean(), false, {
    label: defineMessage("Email customers when a license reaches a limit"),
    group: GROUP,
  }),
  "emails.batchSize": defineSetting("03", "instance", intRange(1, 100), 20, {
    label: defineMessage("Emails sent per sweep"),
    group: GROUP,
  }),
  "emails.maxAttempts": defineSetting("03", "instance", intRange(1, 20), 8, {
    label: defineMessage("Delivery attempts before an email is marked as failed"),
    group: GROUP,
  }),
  "emails.retryBaseSeconds": defineSetting("03", "instance", intRange(5, SECONDS.hour), 30, {
    label: defineMessage("First wait before retrying an email"),
    group: GROUP,
  }),
  "emails.leaseSeconds": defineSetting("03", "instance", intRange(60, SECONDS.hour), 300, {
    label: defineMessage("Time an email stays claimed while it is being sent"),
    group: GROUP,
  }),
  "emails.sweepSeconds": defineSetting("03", "instance", intRange(5, 300), 30, {
    label: defineMessage("Time between sweeps of the email queue"),
    group: GROUP,
  }),
  "emails.connectionTimeoutSeconds": defineSetting("03", "instance", intRange(3, 60), 10, {
    label: defineMessage("Time to connect to a mail server"),
    group: GROUP,
  }),
  "emails.socketTimeoutSeconds": defineSetting("03", "instance", intRange(10, 300), 30, {
    label: defineMessage("Time a mail server may stay silent"),
    group: GROUP,
  }),
  "emails.subjectMaxCharacters": defineSetting("03", "instance", intRange(20, 300), 150, {
    label: defineMessage("Longest email subject"),
    group: GROUP,
  }),
  "emails.bodyMaxCharacters": defineSetting("03", "instance", intRange(500, 50_000), 10_000, {
    label: defineMessage("Longest email body"),
    group: GROUP,
  }),
  "emails.sendTestPerHour": defineSetting("03", "instance", intRange(1, 60), 10, {
    label: defineMessage("Test emails per vendor each hour"),
    group: GROUP,
  }),
  "emails.dnsChecksPerHour": defineSetting("03", "instance", intRange(1, 60), 10, {
    label: defineMessage("Sender DNS checks per vendor each hour"),
    group: GROUP,
  }),
  "emails.outboxRetentionDays": defineSetting("01", "instance", intRange(7, 365), 30, {
    label: defineMessage("Days a sent, failed or held email stays in the outbox"),
    group: GROUP,
  }),
  "emails.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Emails removed per batch by the retention job"),
    group: GROUP,
  }),
  "emails.sendDeadlineSeconds": defineSetting("01", "instance", intRange(10, 600), 60, {
    label: defineMessage("Longest time to deliver one email"),
    group: GROUP,
  }),
  "emails.smtpAllowPrivateHosts": defineSetting("01", "instance", z.boolean(), false, {
    label: defineMessage("Allow the SMTP server of a vendor on a private network address"),
    group: GROUP,
  }),
} as const;

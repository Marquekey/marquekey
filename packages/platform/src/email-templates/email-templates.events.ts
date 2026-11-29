import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: ["email_template.updated", "email_sender.updated", "customer_email.sent"],
});

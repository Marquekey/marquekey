import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: ["store_customer.anonymized", "sales_contact.anonymized"],
});

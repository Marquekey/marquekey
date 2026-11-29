import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["sales.contact_requested"],
  internal: ["sales_contact.handled"],
});

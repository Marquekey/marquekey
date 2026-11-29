import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  invalid_request: {
    status: 400,
    message: defineMessage("The request is not valid"),
    nextStep: defineMessage("Check the fields named in the detail and send the request again"),
  },
  invalid_cursor: {
    status: 400,
    message: defineMessage("The pagination cursor is not valid"),
    nextStep: defineMessage("Start again from the first page, or use the nextCursor of the last response"),
  },

  not_found: {
    status: 404,
    message: defineMessage("The resource does not exist"),
    nextStep: defineMessage("Check the id, the mode and the product of the request"),
  },

  idempotency_conflict: {
    status: 409,
    message: defineMessage("This Idempotency-Key was already used with a different request"),
    nextStep: defineMessage("Use a new Idempotency-Key, or send the same body as the first request"),
  },
  kek_previous_required: {
    status: 409,
    message: defineMessage("The rotation needs the previous key encryption key"),
    nextStep: defineMessage(
      "Put the new key in MARQUEKEY_KEK, keep the old one in MARQUEKEY_KEK_PREVIOUS, restart and run the command again",
    ),
  },
  kek_data_key_opens: {
    status: 409,
    message: defineMessage("The data key still opens with the key encryption keys of the server"),
    nextStep: defineMessage("Nothing is lost: keep MARQUEKEY_KEK as it is and do not mark the data key as lost"),
  },
  kek_rotation_incomplete: {
    status: 409,
    message: defineMessage("Some secrets still need the previous key encryption key"),
    nextStep: defineMessage("Run marquekey-admin kek rotate, or save again the secrets named in the detail"),
  },
  payload_too_large: {
    status: 413,
    message: defineMessage("The request body is too large"),
    nextStep: defineMessage("Send a smaller body"),
  },
  unsupported_media_type: {
    status: 415,
    message: defineMessage("The request body has a Content-Type this operation does not accept"),
    nextStep: defineMessage("Send the body with one of the content types the operation lists in the API reference"),
  },

  rate_limited: {
    status: 429,
    message: defineMessage("Too many requests"),
    nextStep: defineMessage("Wait for the time in the Retry-After header and try again"),
  },
  internal_error: {
    status: 500,
    message: defineMessage("Something went wrong on the server"),
    nextStep: defineMessage("Try again; if it keeps failing, contact the operator of the instance"),
  },

  service_unavailable: {
    status: 503,
    message: defineMessage("The server is not ready"),
    nextStep: defineMessage("Wait a moment and try again; the operator can check the database and the migrations"),
  },

  address_not_allowed: {
    status: 400,
    message: defineMessage("The address is not allowed"),
    nextStep: defineMessage("Use a public HTTPS address"),
  },
  unreachable: {
    status: 422,
    message: defineMessage("The address could not be reached"),
    nextStep: defineMessage("Check that the host is online and reachable from the server"),
  },
  invalid_response: {
    status: 422,
    message: defineMessage("The remote server answered with something that is not valid"),
    nextStep: defineMessage("Check the remote service and try again"),
  },
});

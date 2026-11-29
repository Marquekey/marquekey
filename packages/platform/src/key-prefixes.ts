import { KEY_PREFIXES as activations } from "./activations/activations.keys.ts";
import { KEY_PREFIXES as apiKeys } from "./api-keys/api-keys.keys.ts";
import { KEY_PREFIXES as cloudSignup } from "./cloud-signup/cloud-signup.keys.ts";
import type { KeyPrefixEntry } from "./entries.ts";
import { KEY_PREFIXES as invitations } from "./invitations/invitations.keys.ts";
import { KEY_PREFIXES as licenses } from "./licenses/licenses.keys.ts";
import { KEY_PREFIXES as paymentLinks } from "./payment-links/payment-links.keys.ts";
import { KEY_PREFIXES as platformTokens } from "./platform-tokens/platform-tokens.keys.ts";
import { KEY_PREFIXES as resellers } from "./resellers/resellers.keys.ts";
import { KEY_PREFIXES as scim } from "./scim/scim.keys.ts";
import { KEY_PREFIXES as sessions } from "./sessions/sessions.keys.ts";
import { KEY_PREFIXES as setup } from "./setup/setup.keys.ts";
import { KEY_PREFIXES as storeUsers } from "./store-users/store-users.keys.ts";
import { KEY_PREFIXES as trials } from "./trials/trials.keys.ts";
import { KEY_PREFIXES as trust } from "./trust/trust.keys.ts";
import { KEY_PREFIXES as webhooks } from "./webhooks/webhooks.keys.ts";

export const KEY_PREFIXES = {
  ...activations,
  ...apiKeys,
  ...cloudSignup,
  ...invitations,
  ...licenses,
  ...paymentLinks,
  ...platformTokens,
  ...resellers,
  ...scim,
  ...sessions,
  ...setup,
  ...storeUsers,
  ...trials,
  ...trust,
  ...webhooks,
} as const satisfies Record<string, KeyPrefixEntry>;

import { type ApiMessage, defineMessage, type Locale } from "@marquekey/i18n";
import { type MessageValues, renderSource, requestLocale, translate, translateId } from "@marquekey/i18n/server";

export { type MessageValues, renderSource, requestLocale, translate };

export const PLAIN_DETAIL = defineMessage("{detail}");

export interface Descriptor {
  message: ApiMessage;
  values?: MessageValues;
}

export const described = (message: ApiMessage, values?: MessageValues): Descriptor => ({ message, values });

const ISSUE_MESSAGES: Record<string, ApiMessage> = {
  invalid_type: defineMessage("expected {expected}"),
  too_big: defineMessage("must be at most {maximum}"),
  too_small: defineMessage("must be at least {minimum}"),
  invalid_format: defineMessage("has an invalid format ({format})"),
  not_multiple_of: defineMessage("must be a multiple of {divisor}"),
  unrecognized_keys: defineMessage("has unknown keys: {keys}"),
  invalid_union: defineMessage("does not match any of the accepted shapes"),
  invalid_key: defineMessage("has an invalid key"),
  invalid_element: defineMessage("has an invalid element"),
  invalid_value: defineMessage("must be one of {values}"),
  custom: defineMessage("is invalid"),
};

const DEFAULT_CUSTOM_MESSAGE = "Invalid input";

export interface ValidationIssue {
  code: string;
  path: PropertyKey[];
  message: string;
  expected?: unknown;
  maximum?: unknown;
  minimum?: unknown;
  format?: unknown;
  divisor?: unknown;
  keys?: unknown;
  values?: unknown;
}

const MESSAGE_ID = /^[A-Za-z0-9+/_-]{6}$/;

function listed(value: unknown): unknown {
  return Array.isArray(value) ? value.join(", ") : value;
}

export function translateIssue(locale: Locale, issue: ValidationIssue): string {
  const path = issue.path.map(String).join(".") || "body";
  const translated = MESSAGE_ID.test(issue.message) ? translateId(locale, issue.message) : null;
  if (translated !== null) {
    return `${path}: ${translated}`;
  }
  const generic = ISSUE_MESSAGES[issue.code];
  if (!generic || (issue.code === "custom" && issue.message !== DEFAULT_CUSTOM_MESSAGE)) {
    return `${path}: ${issue.message}`;
  }
  const values: MessageValues = {
    expected: issue.expected,
    maximum: issue.maximum,
    minimum: issue.minimum,
    format: issue.format,
    divisor: issue.divisor,
    keys: listed(issue.keys),
    values: listed(issue.values),
  };
  return `${path}: ${translate(locale, generic, values)}`;
}

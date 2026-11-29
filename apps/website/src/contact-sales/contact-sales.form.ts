import {
  FIELD_LIMITS,
  INTERESTS,
  type Interest,
  isInterest,
  isPlan,
  isWorkEmail,
  PLAN_INTEREST,
  PLANS,
  type Plan,
  SCALE,
  SOURCE_ACTION_PATTERN,
  TEAM_SIZES,
} from "./contact-sales.fields.ts";

export const HUBSPOT_SUBMIT_URL = "https://api.hsforms.com/submissions/v3/integration/submit";
const CONTACT_OBJECT = "0-1";
const PRODUCT_NAME = "Marquekey";
export const CONTACT_SALES_HASH = "contact-sales";
export const HASH_SOURCE_ACTION = "link";
export const SUBMIT_TIMEOUT_MS = 15_000;

export const FORM_FIELDS = [
  "plan",
  "interest",
  "firstName",
  "lastName",
  "email",
  "company",
  "teamSize",
  "scale",
  "message",
] as const;

export type FormField = (typeof FORM_FIELDS)[number];
export type FormInput = Record<FormField, string>;
export type FieldError = "required" | "tooLong" | "email" | "workEmail" | "choose";
export type FieldErrors = Partial<Record<FormField, FieldError>>;

export type SubmitOutcome = { kind: "ok" } | { kind: "down" };

export const TEXT_LIMITS: Partial<Record<FormField, number>> = {
  firstName: FIELD_LIMITS.firstName,
  lastName: FIELD_LIMITS.lastName,
  email: FIELD_LIMITS.email,
  company: FIELD_LIMITS.company,
  message: FIELD_LIMITS.message,
};

const CHOICES: Partial<Record<FormField, readonly string[]>> = {
  plan: PLANS,
  interest: INTERESTS,
  teamSize: TEAM_SIZES,
  scale: SCALE.options,
};

const OPTIONAL: readonly FormField[] = ["scale", "plan"];

export function interestOfPlan(plan: string): Interest | null {
  return isPlan(plan) ? PLAN_INTEREST[plan] : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fieldError(field: FormField, raw: string): FieldError | null {
  const value = raw.trim();
  if (value === "") {
    return OPTIONAL.includes(field) ? null : "required";
  }
  const choices = CHOICES[field];
  if (choices && !choices.includes(value)) {
    return "choose";
  }
  const limit = TEXT_LIMITS[field];
  if (limit !== undefined && value.length > limit) {
    return "tooLong";
  }
  if (field !== "email") {
    return null;
  }
  if (!EMAIL.test(value)) {
    return "email";
  }
  return isWorkEmail(value) ? null : "workEmail";
}

export function validateForm(input: FormInput): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of FORM_FIELDS) {
    const error = fieldError(field, input[field]);
    if (error) {
      errors[field] = error;
    }
  }
  return errors;
}

export type HubSpotForm = { portalId: string; formId: string };

export function hubspotForm(portalId: string | undefined, formId: string | undefined): HubSpotForm | null {
  const portal = portalId?.trim() ?? "";
  const form = formId?.trim() ?? "";
  return portal === "" || form === "" ? null : { portalId: portal, formId: form };
}

export function hubspotEndpoint(form: HubSpotForm): string {
  return `${HUBSPOT_SUBMIT_URL}/${encodeURIComponent(form.portalId)}/${encodeURIComponent(form.formId)}`;
}

export type LeadContext = {
  sourcePath: string;
  sourceAction: string | null;
  pageUri: string;
  pageName: string;
};

export type HubSpotBody = {
  fields: { objectTypeId: typeof CONTACT_OBJECT; name: string; value: string }[];
  context: { pageUri: string; pageName: string };
};

function messageWithDetails(input: FormInput, context: LeadContext): string {
  const details: [string, string][] = [
    ["Plan", input.plan.trim()],
    ["Interest", input.interest.trim()],
    ["Team size", input.teamSize.trim()],
    [SCALE.label, input.scale.trim()],
    ["Source path", context.sourcePath.slice(0, FIELD_LIMITS.sourcePath)],
    ["Source action", context.sourceAction ?? ""],
    ["Product", PRODUCT_NAME],
  ];
  const lines = details.filter(([, value]) => value !== "").map(([label, value]) => `${label}: ${value}`);
  return `${input.message.trimEnd()}\n\n${lines.join("\n")}`;
}

export function buildHubSpotBody(input: FormInput, context: LeadContext): HubSpotBody {
  const values: [string, string][] = [
    ["firstname", input.firstName.trim()],
    ["lastname", input.lastName.trim()],
    ["email", input.email.trim()],
    ["company", input.company.trim()],
    ["message", messageWithDetails(input, context)],
  ];
  return {
    fields: values.map(([name, value]) => ({ objectTypeId: CONTACT_OBJECT, name, value })),
    context: { pageUri: context.pageUri, pageName: context.pageName },
  };
}

export async function submitLead(
  fetchImpl: typeof fetch,
  form: HubSpotForm | null,
  body: HubSpotBody,
  honeypot: string,
  timeoutMs = SUBMIT_TIMEOUT_MS,
): Promise<SubmitOutcome> {
  if (honeypot !== "") {
    return { kind: "ok" };
  }
  if (!form) {
    return { kind: "down" };
  }
  try {
    const response = await fetchImpl(hubspotEndpoint(form), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? { kind: "ok" } : { kind: "down" };
  } catch {
    return { kind: "down" };
  }
}

export function openingSelection(plan: string | null, interest: string | null): { plan: string; interest: string } {
  const chosenPlan = plan !== null && isPlan(plan) ? plan : "";
  const derived = chosenPlan === "" ? null : PLAN_INTEREST[chosenPlan as Plan];
  const chosenInterest = interest !== null && isInterest(interest) ? interest : null;
  return { plan: chosenPlan, interest: chosenInterest ?? derived ?? "" };
}

export type HashRequest = { interest: Interest | null; plan: Plan | null; sourceAction: string };

export function hashRequest(hash: string): HashRequest | null {
  const raw = hash.replace(/^#/, "");
  const split = raw.indexOf("&");
  const head = split === -1 ? raw : raw.slice(0, split);
  const query = split === -1 ? "" : raw.slice(split + 1);
  const [name, value] = head.split("=", 2);
  if (name !== CONTACT_SALES_HASH) {
    return null;
  }
  const params = new URLSearchParams(query);
  const from = params.get("from") ?? "";
  const plan = params.get("plan") ?? "";
  const isValidFrom = from.length <= FIELD_LIMITS.sourceAction && SOURCE_ACTION_PATTERN.test(from);
  return {
    interest: value !== undefined && isInterest(value) ? value : null,
    plan: isPlan(plan) ? plan : null,
    sourceAction: isValidFrom ? from : HASH_SOURCE_ACTION,
  };
}

export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

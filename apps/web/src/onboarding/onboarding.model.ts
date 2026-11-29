import { parseMoney } from "@marquekey/platform/money";
import { isAmountInvalid, isCountInvalid } from "../infra/amounts.ts";
import type { OnboardingPosition, OnboardingProgress, OnboardingStep } from "./onboarding.queries.ts";
import { ONBOARDING_STEPS } from "./onboarding.queries.ts";

const SECONDS_PER_DAY = 86_400;

export function isReachable(step: OnboardingStep, position: OnboardingPosition): boolean {
  return position === "done" || ONBOARDING_STEPS.indexOf(step) <= ONBOARDING_STEPS.indexOf(position);
}

export function needsTestLicense(progress: OnboardingProgress): boolean {
  return progress.step === "done" && progress.product !== null && progress.testLicenseId === null;
}

export function parseItems(text: string): { code: string; label?: string; unit?: string }[] {
  return text
    .split("\n")
    .map((line) => line.split(",").map((part) => part.trim()))
    .filter(([code]) => code)
    .map(([code, ...rest]) => ({ code: code as string, ...(rest.length > 0 ? { label: rest.join(", ") } : {}) }));
}

export function parseLimits(text: string): { code: string; unit?: string; label?: string }[] {
  return text
    .split("\n")
    .map((line) => line.split(",").map((part) => part.trim()))
    .filter(([code]) => code)
    .map(([code, unit, ...label]) => ({
      code: code as string,
      ...(unit ? { unit } : {}),
      ...(label.length > 0 ? { label: label.join(", ") } : {}),
    }));
}

export function toMinorUnits(text: string, currency: string): number | undefined {
  return text.trim() === "" ? undefined : (parseMoney(text, currency) ?? undefined);
}

export interface PlanDraftValues {
  limits: Readonly<Record<string, string>>;
  maxActivations: string;
  price: string;
  documentDays: string;
  graceDays: string;
}

export function isDraftInvalid(draft: PlanDraftValues, currency: string): boolean {
  return (
    isAmountInvalid(draft.price, currency) ||
    [draft.maxActivations, draft.documentDays, draft.graceDays, ...Object.values(draft.limits)].some(isCountInvalid)
  );
}

export function toSeconds(days: string): number | undefined {
  const value = Number(days.trim());
  return days.trim() === "" || !Number.isInteger(value) || value < 0 ? undefined : value * SECONDS_PER_DAY;
}

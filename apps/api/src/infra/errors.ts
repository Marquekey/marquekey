import { type ApiMessage, defineMessage, type Locale } from "@marquekey/i18n";
import type { ERRORS } from "@marquekey/platform/errors";
import { failureOf, isDatabaseUnavailable, postgresCode } from "@marquekey/platform/failures";
import type { Deps, InstanceCaller } from "./context.ts";
import { type MessageValues, renderSource, translate } from "./i18n.ts";

export type ErrorCode = keyof typeof ERRORS;
export type ErrorStatus = (typeof ERRORS)[ErrorCode]["status"];

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly detail: ApiMessage;
  readonly values: MessageValues;
  readonly extra: Record<string, unknown> | undefined;
  caller: InstanceCaller | undefined;
  status: ErrorStatus | undefined;
  afterRollback: ((deps: Deps) => Promise<void>) | undefined;
  nextStep: ApiMessage | undefined;

  constructor(code: ErrorCode, detail: ApiMessage, values: MessageValues = {}, extra?: Record<string, unknown>) {
    super(renderSource(detail, values));
    this.code = code;
    this.detail = detail;
    this.values = values;
    this.extra = extra;
  }

  withCaller(caller: InstanceCaller): this {
    this.caller = caller;
    return this;
  }

  withAfterRollback(report: (deps: Deps) => Promise<void>): this {
    this.afterRollback = report;
    return this;
  }

  withNextStep(nextStep: ApiMessage): this {
    this.nextStep = nextStep;
    return this;
  }

  withStatus(status: ErrorStatus): this {
    this.status = status;
    return this;
  }

  render(locale: Locale): string {
    return translate(locale, this.detail, this.values);
  }
}

const NOT_FOUND = {
  route: defineMessage("route not found"),
  product: defineMessage("product not found"),
};

export const notFound = (what: keyof typeof NOT_FOUND) => new AppError("not_found", NOT_FOUND[what]);

export const isUniqueViolation = (error: unknown) => postgresCode(error) === "23505";

export const isForeignKeyViolation = (error: unknown) => postgresCode(error) === "23503";

const DATABASE_RETRY_AFTER_SECONDS = 5;

export const databaseUnavailable = () =>
  new AppError(
    "service_unavailable",
    defineMessage("the database is not available right now"),
    {},
    { retryAfter: DATABASE_RETRY_AFTER_SECONDS },
  );

export const MESSAGE_LIMIT = 1000;

export function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MESSAGE_LIMIT);
}

export { failureOf, isDatabaseUnavailable };

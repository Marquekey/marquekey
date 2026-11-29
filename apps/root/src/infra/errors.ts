import type { ApiMessage } from "@marquekey/i18n";
import { type MessageValues, renderSource } from "@marquekey/i18n/server";
import type { ERRORS } from "@marquekey/platform/errors";
import { postgresCode } from "@marquekey/platform/failures";

export type ErrorCode = keyof typeof ERRORS;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly detail: ApiMessage;
  readonly values: MessageValues;

  constructor(code: ErrorCode, detail: ApiMessage, values: MessageValues = {}) {
    super(renderSource(detail, values));
    this.code = code;
    this.detail = detail;
    this.values = values;
  }
}

export const isUniqueViolation = (error: unknown) => postgresCode(error) === "23505";

export const isForeignKeyViolation = (error: unknown) => postgresCode(error) === "23503";

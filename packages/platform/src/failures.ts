interface PostgresFailure {
  code?: string;
  constraint_name?: string;
}

const postgresFailure = (error: unknown) =>
  ((error as { cause?: PostgresFailure } | null)?.cause ?? error) as PostgresFailure | null;

export const postgresCode = (error: unknown) => postgresFailure(error)?.code;

const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "CONNECTION_CLOSED",
  "CONNECTION_DESTROYED",
  "CONNECTION_ENDED",
  "CONNECT_TIMEOUT",
  "NO_WRITABLE_HOST",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ETIMEDOUT",
  "25006",
  "57P01",
  "57P02",
  "57P03",
]);

export function isDatabaseUnavailable(error: unknown): boolean {
  const code = postgresCode(error);
  return typeof code === "string" && (UNAVAILABLE_CODES.has(code) || code.startsWith("08"));
}

export function failureOf(error: unknown) {
  const failure = postgresFailure(error);
  return {
    errorClass: error instanceof Error ? error.constructor.name : typeof error,
    ...(typeof failure?.code === "string" && { code: failure.code }),
    ...(typeof failure?.constraint_name === "string" && { constraint: failure.constraint_name }),
  };
}

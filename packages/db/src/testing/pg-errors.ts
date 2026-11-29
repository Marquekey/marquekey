type PgError = { code?: string; constraint_name?: string; cause?: unknown };

export type PgFailure = { code: string | undefined; constraint: string | undefined };

function pgErrorOf(error: unknown): PgError {
  const outer = error as PgError;
  if (outer.code) {
    return outer;
  }
  return (outer.cause as PgError | undefined) ?? outer;
}

export async function pgFailure(run: Promise<unknown>): Promise<PgFailure | undefined> {
  try {
    await run;
    return undefined;
  } catch (error) {
    const pg = pgErrorOf(error);
    return { code: pg.code, constraint: pg.constraint_name };
  }
}

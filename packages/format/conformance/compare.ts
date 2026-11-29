export type Outcome = Record<string, unknown>;

const encoder = new TextEncoder();

function compareBytes(a: string, b: string): number {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = (left[index] as number) - (right[index] as number);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

export function sortedByBytes(values: readonly string[]): string[] {
  return [...values].sort(compareBytes);
}

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Outcome)[key])]),
    );
  }
  return value;
}

export function jsonLine(value: object): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface FieldDiff {
  field: string;
  expected: unknown;
  actual: unknown;
}

export function diffOutcome(expected: Outcome, outcome: Outcome): FieldDiff[] {
  const fields = new Set([...Object.keys(expected), ...Object.keys(outcome).filter((field) => field !== "id")]);
  const diffs: FieldDiff[] = [];
  for (const field of [...fields].sort(compareBytes)) {
    const present = Object.hasOwn(expected, field) === Object.hasOwn(outcome, field);
    if (!present || JSON.stringify(canonical(outcome[field])) !== JSON.stringify(canonical(expected[field]))) {
      diffs.push({ field, expected: expected[field], actual: outcome[field] });
    }
  }
  return diffs;
}

export function matchesExpected(expected: Outcome, outcome: Outcome): boolean {
  return diffOutcome(expected, outcome).length === 0;
}

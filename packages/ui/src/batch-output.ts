export interface BatchFailure {
  code: string;
  count: number;
}

export function batchFailures(output: string): BatchFailure[] {
  const counts = new Map<string, number>();
  for (const line of output.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const entry = JSON.parse(line) as { ok: boolean; code?: string };
    if (!entry.ok && entry.code) {
      counts.set(entry.code, (counts.get(entry.code) ?? 0) + 1);
    }
  }
  return [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count);
}

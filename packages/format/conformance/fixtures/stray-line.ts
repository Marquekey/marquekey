import { createInterface } from "node:readline";
import { outcomeOf } from "../outcome.ts";
import type { ConformanceVector } from "../types.ts";

const strayId = process.argv.at(-1);
for await (const line of createInterface({ input: process.stdin })) {
  const vector = JSON.parse(line) as ConformanceVector;
  if (vector.id === strayId) {
    process.stdout.write("stray debug output\n");
  }
  process.stdout.write(`${JSON.stringify({ id: vector.id, ...(await outcomeOf(vector)) })}\n`);
}

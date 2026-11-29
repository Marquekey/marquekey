import { createInterface } from "node:readline";
import { outcomeOf } from "../outcome.ts";
import type { ConformanceVector } from "../types.ts";

let busy = false;
createInterface({ input: process.stdin }).on("line", async (line) => {
  const vector = JSON.parse(line) as ConformanceVector;
  if (busy) {
    process.stdout.write(`${JSON.stringify({ id: vector.id, result: "overlap" })}\n`);
    return;
  }
  busy = true;
  await new Promise((resolve) => setTimeout(resolve, 10));
  process.stdout.write(`${JSON.stringify({ id: vector.id, ...(await outcomeOf(vector)) })}\n`);
  busy = false;
});

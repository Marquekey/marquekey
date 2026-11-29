import { createInterface } from "node:readline";
import { outcomeOf } from "../outcome.ts";
import type { ConformanceVector } from "../types.ts";

const PRODUCTS = ["prod_vectors", "prod_vectors_other"];

for await (const line of createInterface({ input: process.stdin })) {
  const vector = JSON.parse(line) as ConformanceVector;
  let outcome = await outcomeOf(vector);
  if (outcome.code === "wrong_audience") {
    for (const product of PRODUCTS) {
      const retry = await outcomeOf({ ...vector, input: { ...(vector.input as object), product } });
      if (retry.code !== "wrong_audience") {
        outcome = retry;
        break;
      }
    }
  }
  process.stdout.write(`${JSON.stringify({ id: vector.id, ...outcome })}\n`);
}

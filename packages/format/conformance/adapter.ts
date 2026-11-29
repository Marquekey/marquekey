import { jsonLine } from "./compare.ts";
import { outcomeOf } from "./outcome.ts";
import type { ConformanceVector } from "./types.ts";

const BLANK = /^[ \t\r]*$/;

async function answer(line: string): Promise<string> {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return jsonLine({ result: "error", code: "invalid_config" });
  }
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return jsonLine({ result: "error", code: "invalid_config" });
  }
  const vector = request as ConformanceVector;
  return jsonLine({ id: vector.id, ...(await outcomeOf(vector)) });
}

export async function serveAdapter(): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  const flush = async (line: string) => {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (!BLANK.test(text)) {
      process.stdout.write(`${await answer(text)}\n`);
    }
  };
  for await (const chunk of process.stdin) {
    pending += decoder.decode(chunk as Uint8Array, { stream: true });
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      await flush(line);
    }
  }
  await flush(pending + decoder.decode());
}

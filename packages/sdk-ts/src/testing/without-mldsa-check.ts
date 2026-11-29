import { Marquekey } from "../index.ts";

const [dir = "", product = "", publicKey = ""] = process.argv.slice(2);
const options = { product, publicKey, storage: Marquekey.fileStorage(dir), autoRefresh: false };

function outcomeOf(error: unknown) {
  const failure = error as { code?: string; cause?: unknown; nextStep?: string; message?: string };
  return { code: failure.code, cause: failure.cause, nextStep: failure.nextStep, message: failure.message };
}

const outcomes = [
  await Marquekey.load(options).then(() => ({ code: "loaded" }), outcomeOf),
  await Marquekey.trialAvailable(options).then(() => ({ code: "loaded" }), outcomeOf),
];
console.log(JSON.stringify({ runtime: typeof process.versions.bun === "string" ? "bun" : process.version, outcomes }));

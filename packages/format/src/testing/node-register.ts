import { registerHooks } from "node:module";

const shim = new URL("./bun-test.node.ts", import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "bun:test" ? { url: shim, shortCircuit: true } : nextResolve(specifier, context),
});

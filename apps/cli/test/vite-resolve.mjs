import { pathToFileURL } from "node:url";

const [vite, root, importer] = process.argv.slice(2);
const { createServer } = await import(pathToFileURL(vite).href);
const server = await createServer({
  root,
  configFile: false,
  logLevel: "silent",
  appType: "custom",
  server: { middlewareMode: true },
});
const resolved = await server.pluginContainer.resolveId("#marquekey-dev", importer);
console.log(resolved?.id ?? "unresolved");
await server.close();

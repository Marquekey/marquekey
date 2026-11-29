import { clientAddress, RUNTIME, serveHttp } from "./infra/runtime/server.ts";
import { bootstrap, parseRole, SERVER_ROLES } from "./main.ts";

const role = parseRole(process.argv.slice(2));
if (!role) {
  console.error(`usage: marquekey-server <${SERVER_ROLES.join("|")}>`);
  process.exit(2);
}

const { app, edgeApp, config, close, log, trustedProxyHops } = await bootstrap(role, clientAddress);
const server = app ? serveHttp(app.fetch, { port: config.PORT, trustedProxyHops }) : null;
const edgeServer =
  edgeApp && config.MARQUEKEY_INTERNAL_PORT !== undefined
    ? serveHttp(edgeApp.fetch, { port: config.MARQUEKEY_INTERNAL_PORT, trustedProxyHops: 0 })
    : null;
log("server.started", { role, runtime: RUNTIME, port: server?.port ?? null, internalPort: edgeServer?.port ?? null });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server?.stop();
    await edgeServer?.stop();
    await close();
    process.exit(0);
  });
}

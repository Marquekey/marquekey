import { RUNTIME, serveHttp } from "./infra/runtime/server.ts";
import { bootstrap } from "./main.ts";

const LOOPBACK = "127.0.0.1";

const { app, config, close } = await bootstrap();
const server = serveHttp(app.fetch, { port: config.PORT, hostname: LOOPBACK });
console.log(`root app listening on http://${LOOPBACK}:${server.port} (${RUNTIME})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server.stop();
    await close();
    process.exit(0);
  });
}

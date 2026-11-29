import { sql } from "drizzle-orm";
import { clientAddress, serveHttp } from "../../infra/runtime/server.ts";
import { bootstrap } from "../../main.ts";

const { app, config, trustedProxyHops } = await bootstrap("all", clientAddress);
if (!app) {
  throw new Error("the role all serves the API");
}

app.post("/v1/lab/write", async (c) => {
  await c.var.deps.db.transaction((tx) => tx.execute(sql`create table if not exists ha_lab (id serial primary key)`));
  await c.var.deps.db.transaction((tx) => tx.execute(sql`insert into ha_lab default values`));
  return c.json({ ok: true });
});

app.post("/v1/lab/slow", async (c) => {
  await c.var.deps.db.transaction((tx) => tx.execute(sql`select pg_sleep(30)`));
  return c.json({ ok: true });
});

serveHttp(app.fetch, { port: config.PORT, trustedProxyHops });

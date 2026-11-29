import { Hono } from "hono";
import { clientIp } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { INTERNAL_HEADER } from "../internal/internal.service.ts";
import { askEdge, edgeCertificate } from "./certificates.service.ts";

export function createEdgeApp(deps: Deps) {
  const app = new Hono();
  app.get("/internal/tls/ask", async (c) =>
    c.json(
      await askEdge(deps, clientIp(c.req.raw.headers), c.req.header(INTERNAL_HEADER), c.req.query("domain") ?? ""),
    ),
  );
  app.get("/internal/tls/certificate", async (c) => {
    const pem = await edgeCertificate(
      deps,
      clientIp(c.req.raw.headers),
      c.req.header(INTERNAL_HEADER),
      c.req.query("server_name") ?? "",
    );
    return pem === null ? c.body(null, 204) : c.body(pem, 200, { "content-type": "application/x-pem-file" });
  });
  app.notFound((c) => c.body(null, 404));
  app.onError((error, c) => {
    if (error instanceof AppError && error.code === "not_found") {
      return c.body(null, 404);
    }
    deps.log("certificates.edge.failed", { error: error instanceof Error ? error.message : String(error) });
    return c.body(null, 500);
  });
  return app;
}

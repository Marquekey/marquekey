import { OpenAPIHono } from "@hono/zod-openapi";
import { defineMessage } from "@marquekey/i18n";
import { failureOf } from "@marquekey/platform/failures";
import { ROOT_FILE_MAX_BYTES } from "@marquekey/root-signing";
import { sql } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { registerCertificates } from "./certificates/certificates.routes.ts";
import { ASSET_PATH, registerClients } from "./enterprise/clients/clients.routes.ts";
import { registerDistributionIssuers } from "./enterprise/distribution-issuers/distribution-issuers.routes.ts";
import { isLoopback } from "./infra/auth.ts";
import type { App, AppEnv, Deps } from "./infra/context.ts";
import { AppError } from "./infra/errors.ts";
import { problem } from "./infra/http.ts";
import { serveWeb } from "./infra/static.ts";
import { registerRevocations } from "./revocations/revocations.routes.ts";
import { registerRootKeys } from "./root-keys/root-keys.routes.ts";
import { registerSessions } from "./sessions/sessions.routes.ts";
import { registerSetup } from "./setup/setup.routes.ts";
import { registerSignatures } from "./signatures/signatures.routes.ts";

const BODY_MAX_BYTES = 1_048_576;
const ROOT_FILE_BODY_BYTES = ROOT_FILE_MAX_BYTES + 16 * 1024;
const ROOT_FILE_UPLOAD_PATH = "/v1/root-keys";

export function createApp(deps: Deps): App {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (result.success) {
        return;
      }
      const detail = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
      return problem(c, new AppError("invalid_request", defineMessage("{detail}"), { detail }));
    },
  });
  app.use("*", async (c, next) => {
    if (!isLoopback(c.req.url)) {
      return problem(c, new AppError("forbidden", defineMessage("the root app answers only on this computer")));
    }
    await next();
  });
  const pageHeaders = secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  });
  const assetHeaders = secureHeaders();
  app.use("*", (c, next) =>
    c.req.method === "GET" && ASSET_PATH.test(c.req.path) ? assetHeaders(c, next) : pageHeaders(c, next),
  );
  const limitBody = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => problem(c, new AppError("payload_too_large", defineMessage("the request is too large"))),
    });
  const defaultBodyLimit = limitBody(BODY_MAX_BYTES);
  const rootFileBodyLimit = limitBody(ROOT_FILE_BODY_BYTES);
  app.use("*", (c, next) =>
    c.req.method === "POST" && c.req.path === ROOT_FILE_UPLOAD_PATH
      ? rootFileBodyLimit(c, next)
      : defaultBodyLimit(c, next),
  );
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof AppError) {
      return problem(c, error);
    }
    console.error("unhandled error", failureOf(error));
    return problem(c, new AppError("internal_error", defineMessage("internal error")));
  });
  app.get("/readyz", async (c) => {
    await deps.db.execute(sql`select 1`);
    return c.json({ ok: true });
  });
  registerSetup(app);
  registerSessions(app);
  registerRootKeys(app);
  registerCertificates(app);
  registerRevocations(app);
  registerSignatures(app);
  registerDistributionIssuers(app);
  registerClients(app);
  if (deps.config.ROOT_WEB_DIST) {
    serveWeb(app, deps.config.ROOT_WEB_DIST);
  }
  app.notFound((c) => problem(c, new AppError("not_found", defineMessage("route not found"))));
  return app;
}

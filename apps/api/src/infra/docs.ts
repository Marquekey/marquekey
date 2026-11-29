import { fileURLToPath } from "node:url";
import { defineMessage } from "@marquekey/i18n";
import { sessionMembershipsOf } from "../members/members.service.ts";
import { currentSession, requireWebSession } from "./authz.ts";
import type { App } from "./context.ts";
import { AppError } from "./errors.ts";
import { OPENAPI_PATH } from "./openapi.ts";
import { instanceSetting } from "./settings.ts";
import type { StaticMount } from "./static.ts";

export const DOCS_MOUNT: StaticMount = {
  prefix: "/docs",
  root: fileURLToPath(new URL("../../../docs/dist", import.meta.url)),
  fallback: "index.html",
};

const API_DOCS_PREFIX = "/v1/docs";

function isDocsPath(path: string): boolean {
  return [DOCS_MOUNT.prefix, API_DOCS_PREFIX, OPENAPI_PATH].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

export function registerDocsGate(app: App) {
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return next();
    }
    if (!isDocsPath(c.req.path) || (await instanceSetting(c.var.deps.db, "docs.public"))) {
      return next();
    }
    return requireWebSession.middleware(c, async () => {
      const session = currentSession(c);
      if (
        !session.user.isInstanceOperator &&
        (await sessionMembershipsOf(c.var.deps.db, session.userId)).length === 0
      ) {
        throw new AppError("forbidden", defineMessage("the docs are for members of the instance"));
      }
      await next();
    });
  });
}

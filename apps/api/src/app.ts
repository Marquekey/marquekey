import { OpenAPIHono } from "@hono/zod-openapi";
import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { ROOT_FILE_MAX_BYTES } from "@marquekey/root-signing";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { getPath } from "hono/utils/url";
import { admissionGate } from "./infra/admission.ts";
import { registerAuthHandler } from "./infra/auth-handler.ts";
import { AUTHZ_MATRIX, type AuthzMatrix } from "./infra/authz.registry.ts";
import { clientIp } from "./infra/client-ip.ts";
import type { AppEnv, Deps } from "./infra/context.ts";
import { registerDocsGate } from "./infra/docs.ts";
import {
  AppError,
  databaseUnavailable,
  type ErrorCode,
  failureOf,
  isDatabaseUnavailable,
  notFound,
} from "./infra/errors.ts";
import { bindHostVendor } from "./infra/host.ts";
import { apiSiteAt } from "./infra/host-routing.ts";
import { issuesErrorCode, problem, settingOfIssues } from "./infra/http.ts";
import { PLAIN_DETAIL, requestLocale, translateIssue } from "./infra/i18n.ts";
import { neutralNotFound } from "./infra/neutral-host.ts";
import { registerOpenApi } from "./infra/openapi.ts";
import { requestId } from "./infra/request-context.ts";
import { requestLogs } from "./infra/request-logs.ts";
import { ROUTE_MODULES, type RouteModule } from "./infra/routes.registry.ts";
import { instanceSetting } from "./infra/settings.ts";
import { DEFAULT_HOST_APPS, type HostApps, registerHostApps, registerStatic } from "./infra/static.ts";

const BODY_LIMIT_BYTES = 256 * 1024;
const ASSET_UPLOAD_BODY_BYTES = 3 * 1024 * 1024;
const BUNDLE_UPLOAD_BODY_BYTES = FORMAT_LIMITS.bundleBytes + 16 * 1024;
const BUNDLE_UPLOAD_PATH = /^\/v1\/(marquekey-license\/install|resellers\/[^/]+\/emission-reports)$/;
const ROOT_FILE_BODY_BYTES = ROOT_FILE_MAX_BYTES + 16 * 1024;
const ROOT_FILE_UPLOAD_PATH = /^\/v1\/products\/[^/]+\/modes\/[^/]+\/root\/(import|chain)$/;
const PRODUCT_RESTORE_BODY_BYTES = LIVE_OR_TEST_MODES.length * ROOT_FILE_MAX_BYTES + 16 * 1024;
const PRODUCT_RESTORE_PATH = /^\/v1\/products\/restore$/;
const BRAND_ASSET_UPLOAD_PATH = /^\/v1\/brands\/[^/]+\/assets\/[^/]+$/;
const DISTRIBUTION_BRAND_BODY_BYTES = 8 * 1024 * 1024;
const BATCH_UPLOAD_PATH = /^\/v1\/(airgap\/batches|portal\/licenses\/[^/]+\/offline\/batches)$/;
const DISTRIBUTION_BRAND_PATH = /^\/v1\/distribution\/brands(\/[^/]+)?$/;
const IMPORT_UPLOAD_PATH = /^\/v1\/cloud\/imports$/;
const ARTIFACT_UPLOAD_PATH = /^\/v1\/artifacts\/[^/]+\/files\/[^/]+\/content$/;
const MEGABYTE = 1024 * 1024;
const BRAND_ASSET_PATH = /^\/(brand\/assets\/[^/]+|v1\/brands\/[^/]+\/assets\/[^/]+)$/;
const BRAND_ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const ARTIFACT_CONTENT_PATH = /^\/v1\/artifact-files\/[^/]+\/content$/;
const ARTIFACT_CONTENT_CSP = "default-src 'none'; frame-ancestors 'none'";
const DASHBOARD_PATH = /^\/dashboard(\/|$)/;
const DOCS_PATH = /^\/docs(\/|$)/;
const STORE_TRIAL_PAGE_PATH = /^\/(?!v1\/|dashboard\/|docs\/)(?:[^/]+\/)+trial\/?$/;
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
const panelCsp = (scriptSrc: string, frameSrc: string) =>
  `default-src 'self'; img-src 'self' https:; style-src 'self'; style-src-attr 'unsafe-inline'; script-src ${scriptSrc};${frameSrc} connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;
const DOCS_CSP = panelCsp("'self'", "");
const DASHBOARD_CSP = panelCsp(`'self' ${TURNSTILE_ORIGIN}`, ` frame-src ${TURNSTILE_ORIGIN};`);
const HTTP_EXCEPTION_ERRORS: Partial<Record<number, { code: ErrorCode; detail: ApiMessage }>> = {
  413: { code: "payload_too_large", detail: defineMessage("request body too large") },
  415: {
    code: "unsupported_media_type",
    detail: defineMessage("this operation does not accept a body of this Content-Type"),
  },
};
const INVALID_REQUEST = { code: "invalid_request", detail: defineMessage("the request is not valid") } as const;

export function createApp(
  deps: Deps,
  routeModules: readonly RouteModule[] = ROUTE_MODULES,
  authz: AuthzMatrix = AUTHZ_MATRIX,
  hostApps: HostApps = DEFAULT_HOST_APPS,
) {
  const publicHostname = new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname;
  const app = new OpenAPIHono<AppEnv>({
    getPath: (request) => {
      const path = getPath(request);
      return apiSiteAt(path, new URL(request.url).hostname === publicHostname)?.rest ?? path;
    },
    defaultHook: (result, c) => {
      if (result.success) {
        return;
      }
      const detail = result.error.issues.map((issue) => translateIssue(c.var.locale, issue)).join("; ");
      const setting = settingOfIssues(result.target, result.error.issues);
      const extra = setting === undefined ? undefined : { setting };
      return problem(c, new AppError(issuesErrorCode(result.error.issues), PLAIN_DETAIL, { detail }, extra));
    },
  });
  const isHttps = deps.config.MARQUEKEY_PUBLIC_URL.startsWith("https://");

  app.use("*", async (c, next) => {
    await next();
    if (DASHBOARD_PATH.test(c.req.path)) {
      c.res.headers.set("content-security-policy", DASHBOARD_CSP);
    }
    if (DOCS_PATH.test(c.req.path)) {
      c.res.headers.set("content-security-policy", DOCS_CSP);
    }
    if (BRAND_ASSET_PATH.test(c.req.path)) {
      c.res.headers.set("content-security-policy", BRAND_ASSET_CSP);
    }
    if (STORE_TRIAL_PAGE_PATH.test(c.req.path)) {
      c.res.headers.set("referrer-policy", "no-referrer");
    }
    if (ARTIFACT_CONTENT_PATH.test(c.req.path)) {
      c.res.headers.set("content-security-policy", ARTIFACT_CONTENT_CSP);
      c.res.headers.set("x-frame-options", "DENY");
      c.res.headers.set("referrer-policy", "strict-origin-when-cross-origin");
    }
  });
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'"],
        styleSrc: ["'self'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
      strictTransportSecurity: isHttps ? "max-age=31536000; includeSubDomains" : false,
      referrerPolicy: "same-origin",
    }),
  );
  app.use("*", async (c, next) => {
    c.set("locale", requestLocale(c.req.header("accept-language")));
    await next();
    if (!c.res.headers.has("content-language")) {
      c.header("content-language", c.var.locale);
    }
    c.header("vary", "Accept-Language", { append: true });
  });
  const limitBody = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => problem(c, new AppError("payload_too_large", defineMessage("request body too large"))),
    });
  const defaultBodyLimit = limitBody(BODY_LIMIT_BYTES);
  const assetBodyLimit = limitBody(ASSET_UPLOAD_BODY_BYTES);
  const bundleBodyLimit = limitBody(BUNDLE_UPLOAD_BODY_BYTES);
  const rootFileBodyLimit = limitBody(ROOT_FILE_BODY_BYTES);
  const productRestoreBodyLimit = limitBody(PRODUCT_RESTORE_BODY_BYTES);
  app.use("*", async (c, next) => {
    if (c.req.method === "POST" && IMPORT_UPLOAD_PATH.test(c.req.path)) {
      return limitBody((await instanceSetting(deps.db, "dataImports.maxUploadMegabytes")) * MEGABYTE)(c, next);
    }
    if (c.req.method === "PUT" && ARTIFACT_UPLOAD_PATH.test(c.req.path)) {
      return limitBody(await instanceSetting(deps.db, "artifacts.maxFileBytes"))(c, next);
    }
    if ((c.req.method === "POST" || c.req.method === "PATCH") && DISTRIBUTION_BRAND_PATH.test(c.req.path)) {
      return limitBody(DISTRIBUTION_BRAND_BODY_BYTES)(c, next);
    }
    if (c.req.method === "POST" && BUNDLE_UPLOAD_PATH.test(c.req.path)) {
      return bundleBodyLimit(c, next);
    }
    if (c.req.method === "POST" && ROOT_FILE_UPLOAD_PATH.test(c.req.path)) {
      return rootFileBodyLimit(c, next);
    }
    if (c.req.method === "POST" && PRODUCT_RESTORE_PATH.test(c.req.path)) {
      return productRestoreBodyLimit(c, next);
    }
    if (c.req.method === "POST" && BATCH_UPLOAD_PATH.test(c.req.path)) {
      return limitBody(await instanceSetting(deps.db, "airgapped.batchMaxBytes"))(c, next);
    }
    return c.req.method === "PUT" && BRAND_ASSET_UPLOAD_PATH.test(c.req.path)
      ? assetBodyLimit(c, next)
      : defaultBodyLimit(c, next);
  });
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("authz", authz);
    c.set("clientIp", clientIp(c.req.raw.headers, c.env?.simulatorRun));
    await next();
  });
  app.use("*", admissionGate(deps));
  app.use("*", bindHostVendor);
  app.use("*", requestId);
  app.use("*", requestLogs);

  registerDocsGate(app);
  registerAuthHandler(app);
  for (const module of routeModules) {
    module.registerRoutes(app);
  }

  registerOpenApi(app);
  registerHostApps(app, hostApps);
  registerStatic(app);

  app.notFound(async (c) => {
    const error = notFound("route");
    return (await neutralNotFound(c, error)) ?? problem(c, error);
  });
  app.onError(async (error, c) => {
    if (error instanceof AppError) {
      await error
        .afterRollback?.(c.var.rollbackDeps ?? c.var.deps ?? deps)
        .catch((failure: unknown) =>
          deps.log("request.after_rollback_failed", { path: c.req.path, ...failureOf(failure) }),
        );
      return (await neutralNotFound(c, error)) ?? problem(c, error);
    }
    if (error instanceof HTTPException && error.status === 400) {
      return problem(c, new AppError("invalid_request", defineMessage("the request body is not valid JSON")));
    }
    if (error instanceof HTTPException && error.status >= 400 && error.status < 500) {
      const { code, detail } = HTTP_EXCEPTION_ERRORS[error.status] ?? INVALID_REQUEST;
      return problem(c, new AppError(code, detail));
    }
    deps.log("request.failed", {
      method: c.req.method,
      path: c.req.path,
      requestId: c.var.requestId,
      ...failureOf(error),
    });
    return problem(
      c,
      isDatabaseUnavailable(error)
        ? databaseUnavailable()
        : new AppError("internal_error", defineMessage("internal error")),
    );
  });
  return app;
}

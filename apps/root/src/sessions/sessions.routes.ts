import { clearSessionCookie, sessionToken, setSessionCookie } from "../infra/auth.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { Credentials, CurrentUser } from "./sessions.schemas.ts";
import { signIn, signOut } from "./sessions.service.ts";

const create = defineRoute(
  { public: true },
  {
    method: "post",
    path: "/v1/sessions",
    request: body(Credentials),
    responses: { 200: json(CurrentUser), ...problemResponses },
  },
);

const current = defineRoute(
  { user: true },
  { method: "get", path: "/v1/sessions/current", responses: { 200: json(CurrentUser), ...problemResponses } },
);

const remove = defineRoute(
  { user: true },
  {
    method: "delete",
    path: "/v1/sessions/current",
    responses: { 204: { description: "Signed out" }, ...problemResponses },
  },
);

export function registerSessions(app: App) {
  app.openapi(create, async (c) => {
    const input = c.req.valid("json");
    setSessionCookie(c, await signIn(c.var.deps, input));
    return c.json({ email: input.email }, 200);
  });
  app.openapi(current, (c) => c.json({ email: c.var.user.email }, 200));
  app.openapi(remove, async (c) => {
    await signOut(c.var.deps, sessionToken(c));
    clearSessionCookie(c);
    return c.body(null, 204);
  });
}

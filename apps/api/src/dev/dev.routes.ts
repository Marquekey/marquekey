import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { VECTORS_VERSION, vectorsFor } from "./vectors.ts";

const CACHE_SECONDS = 300;

const vectorsRoute = defineRoute({
  method: "get",
  path: "/v1/dev/vectors",
  operationId: "dev.vectors",
  policy: PUBLIC,
  responses: {
    200: json(
      z
        .object({
          version: z.literal(VECTORS_VERSION).openapi({ example: VECTORS_VERSION }),
          files: z
            .record(z.string(), z.unknown())
            .openapi({ description: "The parsed JSON of every file of the vectors folder, by relative path" }),
        })
        .openapi("DevVectors"),
    ),
    304: { description: "The vectors did not change" },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(vectorsRoute, async (c) => {
    const { body, etag, isUnchanged } = await vectorsFor(c.req.header("if-none-match"));
    const headers = { etag, "cache-control": `public, max-age=${CACHE_SECONDS}` };
    return isUnchanged ? c.body(null, 304, headers) : c.json(body, 200, headers);
  });
}

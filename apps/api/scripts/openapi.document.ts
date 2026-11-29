import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/infra/config.ts";
import type { Deps } from "../src/infra/context.ts";
import { openApiDocument } from "../src/infra/openapi.ts";

const IDP_PATHS = "/scim/v2/";

export const CLI_OPENAPI_FILE = new URL("../../cli/internal/api/openapi.json", import.meta.url);

export function cliOpenApiDocument() {
  const config = loadConfig({
    DATABASE_URL: "postgres://openapi:openapi@db.invalid/openapi",
    MARQUEKEY_KEK: Buffer.alloc(32, 1).toString("base64"),
    MARQUEKEY_SESSION_SECRET: "s".repeat(32),
    MARQUEKEY_STORE_SECRET: "t".repeat(32),
    MARQUEKEY_PUBLIC_URL: "https://licenses.marquekey.com",
  });
  const app = createApp({ config } as unknown as Deps);
  const document = openApiDocument(app);
  const paths = Object.fromEntries(
    Object.entries(document.paths ?? {}).filter(([path]) => !path.startsWith(IDP_PATHS)),
  );
  return { ...document, paths };
}

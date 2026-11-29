import { fileURLToPath } from "node:url";
import { linguiMacros } from "@marquekey/i18n/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { buildContent } from "./tools/build-content.ts";

const CONTENT_OPTIONS = {
  docsDir: fileURLToPath(new URL(".", import.meta.url)),
  repoRoot: fileURLToPath(new URL("../..", import.meta.url)),
};
const BASE = process.env.DOCS_BASE ?? "/docs/";

const CONTENT_INPUTS = ["apps/docs/content", "apps/cli/internal/api/openapi.json", "apps/cli/commands.json"].map(
  (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url)),
);

function docsContent(): Plugin {
  let built: ReturnType<typeof buildContent> | null = null;
  return {
    name: "docs-content",
    configureServer(server) {
      server.watcher.add(CONTENT_INPUTS);
      server.watcher.on("all", (_event, file) => {
        if (CONTENT_INPUTS.some((input) => file.startsWith(input))) {
          built = null;
        }
      });
      server.middlewares.use((request, response, next) => {
        const path = request.url?.match(/^\/docs\/(content\/[A-Za-z0-9/_-]+\.json)$/)?.[1];
        if (!path) {
          next();
          return;
        }
        built ??= buildContent(CONTENT_OPTIONS);
        built
          .then(({ files }) => {
            const body = files.get(path);
            response.statusCode = body ? 200 : 404;
            response.setHeader("content-type", "application/json");
            response.end(body ?? "{}");
          })
          .catch((error: unknown) => {
            built = null;
            next(error);
          });
      });
    },
    async generateBundle() {
      for (const [fileName, source] of (await buildContent(CONTENT_OPTIONS)).files) {
        this.emitFile({ type: "asset", fileName, source });
      }
    },
  };
}

// biome-ignore lint/style/noDefaultExport: Vite loads the config from the default export.
export default defineConfig({
  base: BASE,
  plugins: [linguiMacros(), react(), tailwindcss(), docsContent()],
  server: {
    port: Number(process.env.DOCS_PORT ?? 5300),
    strictPort: true,
    headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
  },
  build: {
    outDir: process.env.DOCS_OUT ?? "dist",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    manifest: true,
  },
});

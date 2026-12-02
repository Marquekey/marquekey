import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { SITE_ORIGIN } from "./src/infra/site.config.ts";

export default defineConfig({
  site: SITE_ORIGIN,
  output: "static",
  trailingSlash: "never",
  server: { port: 4704, host: "127.0.0.1" },
  build: { format: "file", inlineStylesheets: "never", assets: "_assets" },
  vite: {
    plugins: [tailwindcss()],
    build: { assetsInlineLimit: 0 },
  },
});

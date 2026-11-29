import { linguiMacros } from "@marquekey/i18n/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// biome-ignore lint/style/noDefaultExport: Vite loads the config from the default export.
export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  plugins: [linguiMacros(), react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5170,
    strictPort: true,
    proxy: { "/v1": { target: "http://127.0.0.1:4180", changeOrigin: false } },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0 },
});

import { linguiMacros } from "@marquekey/i18n/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// biome-ignore lint/style/noDefaultExport: Vite loads the config from the default export.
export default defineConfig(() => {
  const apiUrl = process.env.API_URL ?? "http://localhost:4100";
  return {
    base: "/dashboard/",
    plugins: [linguiMacros(), react(), tailwindcss()],
    server: {
      port: 5150,
      strictPort: true,
      proxy: { "/v1": { target: apiUrl, changeOrigin: false } },
    },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, manifest: true },
  };
});

import { linguiMacros } from "@marquekey/i18n/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// biome-ignore lint/style/noDefaultExport: Vite loads the config from the default export.
export default defineConfig(({ command }) => {
  const apiUrl = process.env.API_URL ?? "http://localhost:4100";
  const proxy = { target: apiUrl, changeOrigin: false };
  return {
    base: command === "build" ? "/store/" : "/",
    plugins: [linguiMacros(), react(), tailwindcss()],
    server: {
      port: Number(process.env.STORE_PORT ?? 5160),
      strictPort: true,
      proxy: { "/v1": proxy, "/brand": proxy },
    },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, manifest: true },
  };
});

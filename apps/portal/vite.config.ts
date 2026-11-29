import { linguiMacros } from "@marquekey/i18n/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// biome-ignore lint/style/noDefaultExport: Vite loads the config from the default export.
export default defineConfig(() => {
  const proxy = { target: process.env.API_URL ?? "http://localhost:4100", changeOrigin: false };
  return {
    base: "/portal/",
    plugins: [linguiMacros(), react(), tailwindcss()],
    server: {
      port: Number(process.env.PORTAL_PORT ?? 5170),
      strictPort: true,
      proxy: { "/v1": proxy, "/brand": proxy },
    },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, manifest: true },
  };
});

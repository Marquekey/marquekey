import { defineConfig } from "drizzle-kit";

// biome-ignore lint/style/noDefaultExport: drizzle-kit loads the config from the default export.
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/root/root.tables.ts"],
  out: "./root-migrations",
  dbCredentials: { url: process.env.ROOT_DATABASE_URL ?? "" },
});

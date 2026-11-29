import { defineConfig } from "drizzle-kit";

// biome-ignore lint/style/noDefaultExport: drizzle-kit loads the config from the default export.
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/*/*.schema.ts", "./src/enterprise/*/*.schema.ts"],
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});

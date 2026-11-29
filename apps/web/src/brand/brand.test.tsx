import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./brand.page.tsx");
const { brandQuery, DEFAULT_COLORS, previewQuery } = await import("./brand.queries.ts");

const palette = (primary: string) => ({
  background: "#ffffff",
  foreground: "#111827",
  card: "#f7f7f8",
  "card-foreground": "#111827",
  muted: "#eeeff1",
  "muted-foreground": "#4b5563",
  primary,
  "primary-foreground": "#ffffff",
  secondary: "#e4e5e8",
  "secondary-foreground": "#111827",
  accent: "#e0e7ff",
  "accent-foreground": "#111827",
  destructive: "#d0000a",
  "destructive-foreground": "#ffffff",
  warning: "#8a5800",
  success: "#0f7536",
  border: "#d5d7db",
  input: "#8a8d93",
  ring: primary,
  link: primary,
});

const brand = {
  id: "brd_1",
  name: "Acme",
  colors: DEFAULT_COLORS,
  font: "inter" as const,
  radius: 8,
  supportEmail: "help@acme.example",
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  legalName: "Acme Inc.",
  palettes: { light: palette("#1d4ed8"), dark: palette("#93c5fd") },
  assets: {
    logo_light: { contentType: "image/png", sha256: "a".repeat(64), size: 1200 },
    logo_dark: null,
    favicon: null,
    font_woff2: null,
  },
  updatedAt: "2026-10-01T00:00:00Z",
};

test("the form shows the brand, its colors per mode and the preview of store, portal and email", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(brandQuery.queryKey, brand);
      client.setQueryData(previewQuery(DEFAULT_COLORS).queryKey, { palettes: brand.palettes, failures: [] });
    },
  });
  assert.match(html, /value="Acme"/);
  assert.match(html, /value="#1d4ed8"/);
  assert.match(html, /value="#93c5fd"/);
  assert.match(html, /Light mode/);
  assert.match(html, /Dark mode/);
  assert.match(html, /data-testid="brand-preview-light"/);
  assert.match(html, /data-testid="brand-preview-dark"/);
  assert.match(html, /Save changes/);
  assert.match(html, /\/v1\/brands\/brd_1\/assets\/logo_light\?v=aaaaaaaaaaaa/);
  assert.match(html, /Replace/);
});

test("a vendor without a brand is invited to create one and cannot upload logos yet", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(brandQuery.queryKey, null);
      client.setQueryData(previewQuery(DEFAULT_COLORS).queryKey, { palettes: brand.palettes, failures: [] });
    },
  });
  assert.match(html, /Create brand/);
  assert.match(html, /Create the brand first, then upload its logos/);
});

test("insufficient contrast shows the failing pair with a suggestion and blocks saving", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(brandQuery.queryKey, brand);
      client.setQueryData(previewQuery(DEFAULT_COLORS).queryKey, {
        palettes: brand.palettes,
        failures: [
          {
            scheme: "dark",
            foreground: "primary",
            background: "background",
            ratio: 2.1,
            minimum: 3,
            suggestion: "#6b8fe0",
          },
        ],
      });
    },
  });
  assert.match(html, /Dark mode: primary has 2.1:1/);
  assert.match(html, /needs 3:1/);
  assert.match(html, /Use #6b8fe0/);
  assert.match(html, /<button[^>]*disabled[^>]*>[^<]*(<span[^>]*>)?Save changes/);
});

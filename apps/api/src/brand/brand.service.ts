import { createHash } from "node:crypto";
import type { Tx } from "@marquekey/db";
import { BRAND_ASSET_KINDS, type BrandAssetKind, brandAssets, brandPaletteTokens, brands } from "@marquekey/db/brands";
import { brandAssignments } from "@marquekey/db/enterprise/brands";
import { resellers } from "@marquekey/db/resellers";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import {
  assertCapabilityEnabled,
  capabilityLimit,
  capabilityStatus,
  limitReachedInTransaction,
} from "../capabilities/capabilities.service.ts";
import { poweredBy } from "../cloud-plans/cloud-plans.service.ts";
import { actorOf, type BaseDeps, type Deps, type Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { servedSite } from "../infra/host-routing.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { productOfSiteOrNone } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readSettings } from "../infra/settings.ts";
import { type BrandAssetLimits, type BrandAssetProblem, checkBrandAsset } from "./brand.assets.ts";
import {
  type BrandColors,
  COLOR_SCHEMES,
  type ColorScheme,
  type ContrastFailure,
  contrastFailures,
  DEFAULT_COLORS,
  deriveBrandPalettes,
  type Palette,
  paletteContrasts,
  THEME_TOKENS,
} from "./brand.palette.ts";

export const BRAND_FONTS = ["inter", "system", "serif", "mono", "custom"] as const;
export type BrandFont = (typeof BRAND_FONTS)[number];

export const FONT_STACKS: Record<Exclude<BrandFont, "custom">, string> = {
  inter: `"Inter Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
  system: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
  serif: `ui-serif, Georgia, Cambria, "Times New Roman", serif`,
  mono: `"JetBrains Mono Variable", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`,
};

export const CUSTOM_FONT_FAMILY = "Brand Font";

export type BrandRow = typeof brands.$inferSelect;

interface AssetMeta {
  kind: BrandAssetKind;
  contentType: string;
  sha256: string;
  size: number;
}

export interface BrandFields {
  name: string;
  colors: BrandColors;
  font: BrandFont | null;
  radius: number;
  supportEmail: string | null;
  supportUrl: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  legalName: string | null;
}

const BRANDS_ORDER: Keyset = { sort: brands.createdAt, id: brands.id, direction: "asc" };

const brandNotFound = () => new AppError("not_found", defineMessage("brand not found"));

export function paletteRows(vendorId: string, brandId: string, palettes: Record<ColorScheme, Palette>) {
  return COLOR_SCHEMES.flatMap((scheme) =>
    THEME_TOKENS.map((token) => ({ vendorId, brandId, scheme, token, value: palettes[scheme][token] })),
  );
}

function palettesOf(rows: { scheme: string; token: string; value: string }[]) {
  const palettes: Record<string, Record<string, string>> = { light: {}, dark: {} };
  for (const row of rows) {
    palettes[row.scheme] = { ...palettes[row.scheme], [row.token]: row.value };
  }
  return palettes as Record<ColorScheme, Palette>;
}

function assetsOf(rows: AssetMeta[]) {
  return Object.fromEntries(
    BRAND_ASSET_KINDS.map((kind) => {
      const row = rows.find((asset) => asset.kind === kind);
      return [kind, row ? { contentType: row.contentType, sha256: row.sha256, size: row.size } : null];
    }),
  ) as Record<BrandAssetKind, { contentType: string; sha256: string; size: number } | null>;
}

function brandView(row: BrandRow, tokens: { scheme: string; token: string; value: string }[], assets: AssetMeta[]) {
  return {
    id: row.id,
    name: row.name,
    colors: row.colors as BrandColors,
    font: row.font as BrandFont | null,
    radius: row.radius,
    supportEmail: row.supportEmail,
    supportUrl: row.supportUrl,
    termsUrl: row.termsUrl,
    privacyUrl: row.privacyUrl,
    legalName: row.legalName,
    default: row.isDefault,
    palettes: palettesOf(tokens),
    assets: assetsOf(assets),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function viewsOf(db: BaseDeps["db"] | Tx, rows: readonly BrandRow[]) {
  if (rows.length === 0) {
    return [];
  }
  const ids = rows.map((row) => row.id);
  const [tokens, assets] = await Promise.all([
    db.select().from(brandPaletteTokens).where(inArray(brandPaletteTokens.brandId, ids)),
    db
      .select({
        brandId: brandAssets.brandId,
        kind: brandAssets.kind,
        contentType: brandAssets.contentType,
        sha256: brandAssets.sha256,
        size: brandAssets.size,
      })
      .from(brandAssets)
      .where(inArray(brandAssets.brandId, ids)),
  ]);
  return rows.map((row) =>
    brandView(
      row,
      tokens.filter((token) => token.brandId === row.id),
      assets.filter((asset) => asset.brandId === row.id),
    ),
  );
}

async function viewOf(db: BaseDeps["db"] | Tx, row: BrandRow) {
  const [view] = await viewsOf(db, [row]);
  return view as ReturnType<typeof brandView>;
}

function assertContrast(colors: BrandColors) {
  const failure = contrastFailures(colors)[0];
  if (failure) {
    throw contrastError(failure);
  }
}

function contrastError(failure: ContrastFailure) {
  return new AppError(
    "brand_contrast_insufficient",
    defineMessage(
      "{foreground} on {background} in the {scheme} mode is {ratio}:1 and needs {minimum}:1; try {suggestion}",
    ),
    {
      foreground: failure.foreground,
      background: failure.background,
      scheme: failure.scheme,
      ratio: Math.floor(failure.ratio * 100) / 100,
      minimum: failure.minimum,
      suggestion: failure.suggestion,
    },
    {
      failure: {
        scheme: failure.scheme,
        foreground: failure.foreground,
        background: failure.background,
        ratio: Math.floor(failure.ratio * 100) / 100,
        minimum: failure.minimum,
        criterion: failure.criterion,
        suggestion: failure.suggestion,
      },
    },
  );
}

export async function assetLimits(db: BaseDeps["db"] | Tx): Promise<BrandAssetLimits> {
  const settings = await readSettings(db, ["brand.maxLogoKb", "brand.maxFaviconKb", "brand.maxFontKb"]);
  return {
    logoKb: settings["brand.maxLogoKb"],
    faviconKb: settings["brand.maxFaviconKb"],
    fontKb: settings["brand.maxFontKb"],
  };
}

async function ownedBrand(db: BaseDeps["db"] | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(brands)
    .where(
      and(eq(brands.vendorId, principal.vendorId), resellerMatches(brands.resellerId, principal), eq(brands.id, id)),
    );
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw brandNotFound();
  }
  return row;
}

export async function listBrands(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "brd_");
  const rows = await deps.db
    .select()
    .from(brands)
    .where(
      and(
        eq(brands.vendorId, principal.vendorId),
        resellerMatches(brands.resellerId, principal),
        afterPosition(window, BRANDS_ORDER),
      ),
    )
    .orderBy(...orderOf(BRANDS_ORDER))
    .limit(window.limit + 1);
  const page = toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => row,
  );
  return { ...page, data: await viewsOf(deps.db, page.data) };
}

export async function getBrand(deps: BaseDeps, principal: Principal, id: string) {
  return viewOf(deps.db, await ownedBrand(deps.db, principal, id));
}

export function previewBrand(fields: BrandFields) {
  const palettes = deriveBrandPalettes(fields.colors);
  return {
    palettes,
    failures: contrastFailures(fields.colors).map((failure) => ({
      ...failure,
      ratio: Math.floor(failure.ratio * 100) / 100,
    })),
    contrasts: Object.fromEntries(
      COLOR_SCHEMES.map((scheme) => [
        scheme,
        paletteContrasts(palettes[scheme]).map((pair) => ({ ...pair, ratio: Math.floor(pair.ratio * 100) / 100 })),
      ]),
    ) as Record<ColorScheme, { foreground: string; background: string; ratio: number; minimum: number }[]>,
  };
}

export async function createBrand(deps: Deps, principal: Principal, fields: BrandFields) {
  assertContrast(fields.colors);
  if (fields.font === "custom") {
    throw customFontMissing();
  }
  const now = deps.now();
  const id = newId("brd_", now);
  const palettes = deriveBrandPalettes(fields.colors);
  const exists = () => new AppError("brand_exists", defineMessage("this vendor already has a brand"));
  const own = and(eq(brands.vendorId, principal.vendorId), resellerMatches(brands.resellerId, principal));
  const row = await deps.db
    .transaction(async (tx) => {
      await tx.execute(lockKey(principal));
      const [existing] = await tx.select({ total: count() }).from(brands).where(own);
      const used = existing?.total ?? 0;
      const isFirst = used === 0;
      if (!isFirst) {
        if (principal.resellerId !== null) {
          throw exists();
        }
        await assertExtraBrandFits({ ...deps, db: tx }, principal, used - 1);
      }
      const [created] = await tx
        .insert(brands)
        .values({
          id,
          vendorId: principal.vendorId,
          resellerId: principal.resellerId,
          ...fields,
          isDefault: isFirst,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await tx.insert(brandPaletteTokens).values(paletteRows(principal.vendorId, id, palettes));
      await recordForPrincipal(tx, principal, {
        action: "brand.updated",
        vendorId: principal.vendorId,
        at: now,
        data: { brandId: id, change: "created" },
      });
      return created as BrandRow;
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
  return viewOf(deps.db, row);
}

async function assertExtraBrandFits(gate: Deps, principal: Principal, extra: number) {
  await assertCapabilityEnabled(gate, "brands.multiple", principal.vendorId);
  const limit = await capabilityLimit(gate, "brands", principal.vendorId);
  if (limit !== null && extra >= limit) {
    throw await limitReachedInTransaction(
      gate,
      { vendorId: principal.vendorId, limitKey: "brands", used: extra, actor: actorOf(principal) },
      limit,
    );
  }
}

function lockKey(principal: Principal) {
  return sql`select pg_advisory_xact_lock(hashtext(${`brand:${principal.vendorId}:${principal.resellerId ?? ""}`}))`;
}

const customFontMissing = () =>
  new AppError(
    "invalid_request",
    defineMessage("font: upload the font file before choosing a custom font"),
    {},
    { setting: "font" },
  );

export async function updateBrand(deps: BaseDeps, principal: Principal, id: string, patch: Partial<BrandFields>) {
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const current = await ownedBrand(tx, principal, id, "update");
    const next: BrandFields = {
      name: patch.name ?? current.name,
      colors: patch.colors ?? (current.colors as BrandColors),
      font: patch.font === undefined ? (current.font as BrandFont | null) : patch.font,
      radius: patch.radius ?? current.radius,
      supportEmail: patch.supportEmail === undefined ? current.supportEmail : patch.supportEmail,
      supportUrl: patch.supportUrl === undefined ? current.supportUrl : patch.supportUrl,
      termsUrl: patch.termsUrl === undefined ? current.termsUrl : patch.termsUrl,
      privacyUrl: patch.privacyUrl === undefined ? current.privacyUrl : patch.privacyUrl,
      legalName: patch.legalName === undefined ? current.legalName : patch.legalName,
    };
    assertContrast(next.colors);
    if (next.font === "custom") {
      const [font] = await tx
        .select({ id: brandAssets.id })
        .from(brandAssets)
        .where(and(eq(brandAssets.brandId, id), eq(brandAssets.kind, "font_woff2")));
      if (!font) {
        throw customFontMissing();
      }
    }
    const [saved] = await tx
      .update(brands)
      .set({ ...next, updatedAt: now })
      .where(and(eq(brands.vendorId, principal.vendorId), eq(brands.id, id)))
      .returning();
    if (patch.colors) {
      await tx.delete(brandPaletteTokens).where(eq(brandPaletteTokens.brandId, id));
      await tx.insert(brandPaletteTokens).values(paletteRows(principal.vendorId, id, deriveBrandPalettes(next.colors)));
    }
    await recordForPrincipal(tx, principal, {
      action: "brand.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { brandId: id, change: "updated", fields: Object.keys(patch) },
    });
    return saved as BrandRow;
  });
  return viewOf(deps.db, row);
}

const PROBLEM_MESSAGES: Record<BrandAssetProblem, ReturnType<typeof defineMessage>> = {
  type_not_allowed: defineMessage("{kind} must be one of: {types}"),
  too_large: defineMessage("{kind} is larger than {size} KB"),
  bad_dimensions: defineMessage("{kind} must be at most {maximum} by {maximum} pixels"),
  malformed: defineMessage("{kind} is not a complete file of its type"),
  svg_entities: defineMessage("SVG with a DTD or entities"),
  svg_malformed: defineMessage("not a well-formed SVG document"),
  svg_processing_instruction: defineMessage("SVG with processing instructions or a DOCTYPE"),
  svg_element: defineMessage("SVG element <{element}> is not allowed"),
  svg_style: defineMessage("SVG style on <{element}> has a property or value that is not allowed"),
  svg_attribute: defineMessage("SVG attribute {attribute} on <{element}> is not allowed"),
};

export async function putBrandAsset(
  deps: BaseDeps,
  principal: Principal,
  id: string,
  kind: BrandAssetKind,
  bytes: Uint8Array,
) {
  await ownedBrand(deps.db, principal, id);
  const checked = checkBrandAsset(kind, bytes, await assetLimits(deps.db));
  if (!checked.ok) {
    const code = checked.problem === "too_large" ? "asset_too_large" : "asset_type_unsupported";
    throw new AppError(code, PROBLEM_MESSAGES[checked.problem], checked.values);
  }
  const now = deps.now();
  const stored = Buffer.from(bytes);
  const sha256 = createHash("sha256").update(stored).digest("hex");
  const row = await deps.db.transaction(async (tx) => {
    const current = await ownedBrand(tx, principal, id, "update");
    await tx
      .insert(brandAssets)
      .values({
        id: newId("bra_", now),
        vendorId: principal.vendorId,
        brandId: id,
        kind,
        contentType: checked.contentType,
        bytes: stored,
        sha256,
        size: stored.length,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [brandAssets.brandId, brandAssets.kind],
        set: { contentType: checked.contentType, bytes: stored, sha256, size: stored.length, createdAt: now },
      });
    const [saved] = await tx
      .update(brands)
      .set({ updatedAt: now })
      .where(and(eq(brands.vendorId, principal.vendorId), eq(brands.id, current.id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "brand.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { brandId: id, change: "asset_set", kind, sha256 },
    });
    return saved as BrandRow;
  });
  return viewOf(deps.db, row);
}

export async function removeBrandAsset(deps: BaseDeps, principal: Principal, id: string, kind: BrandAssetKind) {
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const current = await ownedBrand(tx, principal, id, "update");
    const removed = await tx
      .delete(brandAssets)
      .where(and(eq(brandAssets.vendorId, principal.vendorId), eq(brandAssets.brandId, id), eq(brandAssets.kind, kind)))
      .returning({ id: brandAssets.id });
    if (removed.length === 0) {
      throw new AppError("not_found", defineMessage("this brand has no such asset"));
    }
    const font = kind === "font_woff2" && current.font === "custom" ? { font: null } : {};
    const [saved] = await tx
      .update(brands)
      .set({ ...font, updatedAt: now })
      .where(and(eq(brands.vendorId, principal.vendorId), eq(brands.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "brand.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { brandId: id, change: "asset_removed", kind },
    });
    return saved as BrandRow;
  });
  return viewOf(deps.db, row);
}

export async function readOwnedBrandAsset(deps: BaseDeps, principal: Principal, id: string, kind: BrandAssetKind) {
  await ownedBrand(deps.db, principal, id);
  const [asset] = await deps.db
    .select({ contentType: brandAssets.contentType, bytes: brandAssets.bytes, sha256: brandAssets.sha256 })
    .from(brandAssets)
    .where(and(eq(brandAssets.vendorId, principal.vendorId), eq(brandAssets.brandId, id), eq(brandAssets.kind, kind)));
  if (!asset) {
    throw new AppError("not_found", defineMessage("this brand has no such asset"));
  }
  return asset;
}

export interface ResolvedBrand {
  id: string | null;
  configured: boolean;
  name: string;
  colors: BrandColors;
  palettes: Record<ColorScheme, Palette>;
  font: BrandFont;
  radius: number;
  supportEmail: string | null;
  supportUrl: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  legalName: string | null;
  assets: Record<BrandAssetKind, { contentType: string; sha256: string; size: number } | null>;
}

export interface BrandSelector {
  multiple: boolean;
  resellerId?: string | null;
  brandId?: string | null;
  productId?: string | null;
  locale?: string | null;
}

type SelectorDeps = Parameters<typeof capabilityStatus>[0];

export async function brandSelector(
  deps: SelectorDeps,
  vendorId: string,
  choice: Omit<BrandSelector, "multiple"> = {},
): Promise<BrandSelector> {
  const multiple = (await capabilityStatus(deps, "brands.multiple", vendorId)) === "enabled";
  return { ...choice, multiple };
}

const ownVendorBrand = (vendorId: string) =>
  and(eq(brands.vendorId, vendorId), resellerMatches(brands.resellerId, { resellerId: null }));

export async function brandRowFor(
  db: BaseDeps["db"] | Tx,
  vendorId: string,
  selector: BrandSelector | undefined,
): Promise<BrandRow | null> {
  if (selector?.resellerId) {
    const [own] = await db
      .select()
      .from(brands)
      .where(and(eq(brands.vendorId, vendorId), eq(brands.resellerId, selector.resellerId)))
      .orderBy(asc(brands.createdAt))
      .limit(1);
    return own ?? null;
  }
  if (selector?.multiple) {
    if (selector.brandId) {
      const [byHost] = await db
        .select()
        .from(brands)
        .where(and(ownVendorBrand(vendorId), eq(brands.id, selector.brandId)));
      if (byHost) {
        return byHost;
      }
    }
    if (selector.productId) {
      const assigned = await db
        .select({ brandId: brandAssignments.brandId, locale: brandAssignments.locale })
        .from(brandAssignments)
        .where(and(eq(brandAssignments.vendorId, vendorId), eq(brandAssignments.productId, selector.productId)));
      const wanted =
        assigned.find((row) => selector.locale && row.locale === selector.locale) ??
        assigned.find((row) => row.locale === null);
      if (wanted) {
        const [byProduct] = await db
          .select()
          .from(brands)
          .where(and(ownVendorBrand(vendorId), eq(brands.id, wanted.brandId)));
        if (byProduct) {
          return byProduct;
        }
      }
    }
  }
  const [row] = await db
    .select()
    .from(brands)
    .where(and(ownVendorBrand(vendorId), eq(brands.isDefault, true)))
    .orderBy(asc(brands.createdAt))
    .limit(1);
  return row ?? null;
}

export async function resolveBrand(
  db: BaseDeps["db"] | Tx,
  vendorId: string,
  selector?: BrandSelector,
): Promise<ResolvedBrand> {
  const row = await brandRowFor(db, vendorId, selector);
  if (!row) {
    const [owner] = selector?.resellerId
      ? await db
          .select({ name: resellers.name })
          .from(resellers)
          .where(and(eq(resellers.vendorId, vendorId), eq(resellers.id, selector.resellerId)))
      : await db.select({ name: vendors.name }).from(vendors).where(eq(vendors.id, vendorId));
    return {
      id: null,
      configured: false,
      name: owner?.name ?? "",
      colors: DEFAULT_COLORS,
      palettes: deriveBrandPalettes(DEFAULT_COLORS),
      font: "inter",
      radius: 8,
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      legalName: null,
      assets: assetsOf([]),
    };
  }
  const view = await viewOf(db, row);
  return {
    id: row.id,
    configured: true,
    name: view.name,
    colors: view.colors,
    palettes: view.palettes,
    font: view.font ?? "inter",
    radius: view.radius,
    supportEmail: view.supportEmail,
    supportUrl: view.supportUrl,
    termsUrl: view.termsUrl,
    privacyUrl: view.privacyUrl,
    legalName: view.legalName,
    assets: view.assets,
  };
}

export async function brandOfHost(
  deps: Deps,
  hostname: string,
  choice: { product?: string | undefined; locale?: string | null } = {},
) {
  const host = await servedSite(deps, hostname);
  if (!host) {
    throw new AppError("not_found", defineMessage("brand not found"));
  }
  const product = await productOfSiteOrNone(deps.db, host, choice.product);
  const selector = await brandSelector(deps, host.vendorId, {
    resellerId: host.resellerId,
    brandId: host.brandId,
    productId: product?.id ?? null,
    locale: choice.locale ?? null,
  });
  const brand = await resolveBrand(deps.db, host.vendorId, selector);
  return { ...brand, poweredBy: await brandPoweredBy(deps.db, host.vendorId, host.resellerId, deps.now()) };
}

export async function readPublicAsset(
  deps: Deps,
  hostname: string,
  kind: "logo-light" | "logo-dark" | "favicon" | "font",
  brandParam?: string | null,
) {
  const host = await servedSite(deps, hostname);
  const wanted: BrandAssetKind[] = {
    "logo-light": ["logo_light" as const],
    "logo-dark": ["logo_dark" as const, "logo_light" as const],
    favicon: ["favicon" as const],
    font: ["font_woff2" as const],
  }[kind];
  if (host) {
    const selector = await brandSelector(deps, host.vendorId, {
      resellerId: host.resellerId,
      brandId: brandParam ?? host.brandId,
      productId: host.productId,
    });
    const row = await brandRowFor(deps.db, host.vendorId, selector);
    for (const assetKind of row ? wanted : []) {
      const [asset] = await deps.db
        .select({ contentType: brandAssets.contentType, bytes: brandAssets.bytes, sha256: brandAssets.sha256 })
        .from(brandAssets)
        .where(
          and(
            eq(brandAssets.vendorId, host.vendorId),
            eq(brandAssets.brandId, row?.id ?? ""),
            eq(brandAssets.kind, assetKind),
          ),
        );
      if (asset) {
        return asset;
      }
    }
  }
  throw new AppError("not_found", defineMessage("this brand has no such asset"));
}

export async function brandPoweredBy(
  db: BaseDeps["db"] | Tx,
  vendorId: string,
  resellerId: string | null | undefined,
  at: Date,
): Promise<boolean> {
  return resellerId ? false : poweredBy(db, vendorId, at);
}

export function emailBrandOf(brand: ResolvedBrand) {
  const light = brand.palettes.light;
  return {
    name: brand.name,
    legalName: brand.legalName,
    supportEmail: brand.supportEmail,
    supportUrl: brand.supportUrl,
    termsUrl: brand.termsUrl,
    privacyUrl: brand.privacyUrl,
    hasLogo: brand.assets.logo_light !== null,
    radius: brand.radius,
    colors: {
      background: light.background,
      card: light.card,
      text: light.foreground,
      muted: light["muted-foreground"],
      border: light.border,
      link: light.link,
      button: light.primary,
      buttonText: light["primary-foreground"],
    },
  };
}

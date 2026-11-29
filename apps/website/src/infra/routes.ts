import { blogPosts } from "../blog/blog.posts.ts";
import { competitors } from "../compare/compare.data.ts";
import { legalSlugs } from "../legal/legal.copy.ts";
import { productAreas } from "../product/product.catalog.ts";
import { useCaseSlugs } from "../use-cases/use-cases.data.ts";
import { type LocaleCode, locales } from "./i18n.ts";

export type PageKey =
  | "pricing"
  | "format"
  | "compare"
  | "compare-entry"
  | "security"
  | "legal"
  | "blog"
  | "blog-post"
  | "changelog"
  | "how-it-works"
  | "install"
  | "product"
  | "product-area"
  | "use-cases"
  | "use-case"
  | "enterprise"
  | "cloud"
  | "open-source"
  | "contact"
  | "brand";

export type RouteDef = {
  route: string;
  page: PageKey;
  feature: string;
  slug?: string;
  locales: readonly LocaleCode[];
};

const everyLocale = locales.map((locale) => locale.code);
const englishOnly: readonly LocaleCode[] = ["en"];

export function dynamicRoutes(): RouteDef[] {
  const simple = (route: string, page: PageKey, feature = route): RouteDef => ({
    route,
    page,
    feature,
    locales: everyLocale,
  });
  return [
    simple("pricing", "pricing"),
    simple("format", "format"),
    simple("compare", "compare"),
    ...competitors.map(
      (item): RouteDef => ({
        route: `compare/${item.slug}`,
        page: "compare-entry",
        feature: "compare",
        slug: item.slug,
        locales: everyLocale,
      }),
    ),
    simple("security", "security"),
    ...legalSlugs.map(
      (slug): RouteDef => ({ route: `legal/${slug}`, page: "legal", feature: "legal", slug, locales: englishOnly }),
    ),
    { route: "blog", page: "blog", feature: "blog", locales: englishOnly },
    ...blogPosts.map(
      (post): RouteDef => ({
        route: `blog/${post.slug}`,
        page: "blog-post",
        feature: "blog",
        slug: post.slug,
        locales: englishOnly,
      }),
    ),
    { route: "changelog", page: "changelog", feature: "changelog", locales: englishOnly },
    simple("how-it-works", "how-it-works"),
    simple("install", "install"),
    simple("product", "product"),
    ...productAreas.map(
      (area): RouteDef => ({
        route: `product/${area}`,
        page: "product-area",
        feature: "product",
        slug: area,
        locales: everyLocale,
      }),
    ),
    simple("use-cases", "use-cases"),
    ...useCaseSlugs.map(
      (slug): RouteDef => ({
        route: `use-cases/${slug}`,
        page: "use-case",
        feature: "use-cases",
        slug,
        locales: everyLocale,
      }),
    ),
    simple("enterprise", "enterprise"),
    simple("cloud", "cloud"),
    simple("open-source", "open-source"),
    simple("contact", "contact"),
    simple("brand", "brand"),
  ];
}

export const staticRoutes: readonly { route: string; feature: string }[] = [
  { route: "", feature: "home" },
  { route: "sponsors", feature: "sponsor" },
  { route: "built-with", feature: "built-with" },
  { route: "404", feature: "not-found" },
];

export function featureOfRoute(route: string): string | undefined {
  return [...staticRoutes, ...dynamicRoutes()].find((item) => item.route === route)?.feature;
}

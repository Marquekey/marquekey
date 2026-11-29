import { alternates, type LocaleCode, localeByCode, localePath } from "./i18n.ts";
import { SITE_ORIGIN, siteConfig } from "./site.config.ts";

export type PageSeo = {
  title: string;
  description: string;
  route: string;
  locale?: LocaleCode;
  available?: readonly LocaleCode[];
  noindex?: boolean;
  jsonLd?: readonly Record<string, unknown>[];
};

export type ResolvedSeo = {
  title: string;
  description: string;
  canonical: string;
  image: string;
  robots: string;
  htmlLang: string;
  ogLocale: string;
  alternateOgLocales: string[];
  alternates: { hreflang: string; href: string }[];
  defaultHref: string | null;
  jsonLd: readonly Record<string, unknown>[];
};

export function canonicalUrl(path: string): string {
  const clean = path.replace(/\/+$/, "");
  return `${SITE_ORIGIN}${clean === "" ? "/" : clean}`;
}

export function ogPath(path: string): string {
  return `/og${path === "/" ? "/index" : path}.png`;
}

export function resolveSeo(page: PageSeo): ResolvedSeo {
  const locale = localeByCode(page.locale ?? "en");
  const links = alternates(page.route, page.available);
  const canonical = canonicalUrl(localePath(locale.code, page.route));
  const organization = {
    "@type": "Organization",
    "@id": `${SITE_ORIGIN}/#organization`,
    name: siteConfig.name,
    url: SITE_ORIGIN,
    logo: `${SITE_ORIGIN}/apple-touch-icon.png`,
  };
  const website = {
    "@type": "WebSite",
    "@id": `${SITE_ORIGIN}/#website`,
    name: siteConfig.name,
    url: SITE_ORIGIN,
    publisher: { "@id": organization["@id"] },
  };
  const extra = (page.jsonLd ?? []).map(({ "@context": _context, ...rest }) => rest);
  const graph: Record<string, unknown>[] = [
    ...(page.route === "" ? [organization, website] : []),
    {
      "@type": "WebPage",
      "@id": `${canonical}#webpage`,
      url: canonical,
      name: page.title,
      description: page.description,
      inLanguage: locale.htmlLang,
      isPartOf: { "@id": website["@id"] },
    },
    ...extra,
  ];
  if (page.route !== "") {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: siteConfig.name, item: canonicalUrl(localePath(locale.code, "")) },
        { "@type": "ListItem", position: 2, name: page.title, item: canonical },
      ],
    });
  }
  const jsonLd: Record<string, unknown>[] =
    page.noindex === true ? [] : [{ "@context": "https://schema.org", "@graph": graph }];
  const english = links.find((link) => link.code === "en");
  return {
    title: page.title,
    description: page.description,
    canonical,
    image: `${SITE_ORIGIN}${ogPath(localePath(locale.code, page.route))}`,
    robots: page.noindex === true ? "noindex, nofollow" : "index, follow, max-image-preview:large",
    htmlLang: locale.htmlLang,
    ogLocale: locale.ogLocale,
    alternateOgLocales: links
      .filter((link) => link.code !== locale.code)
      .map((link) => localeByCode(link.code).ogLocale),
    alternates: links.map((link) => ({ hreflang: link.hreflang, href: canonicalUrl(link.path) })),
    defaultHref: english ? canonicalUrl(english.path) : null,
    jsonLd,
  };
}

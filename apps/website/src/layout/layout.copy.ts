import { type LocaleCode, type LocalizedCopy, localePath, type Widen } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";

const en = {
  skipToContent: "Skip to content",
  brandLabel: "marquekey home",
  mainNavigation: "Main",
  mobileNavigation: "Menu",
  openMenu: "Open menu",
  closeMenu: "Close menu",
  getStarted: "Get started",
  signIn: "Sign in",
  language: "Language",
  nav: { product: "Product", useCases: "Use cases", format: "Format", pricing: "Pricing" },
  docs: "Docs",
  repo: "GitHub",
  sponsors: "Sponsors",
  footer: {
    tagline: "Licensing for software that runs on your customer's infrastructure.",
    howItWorks: "How it works",
    quickstart: "Quickstart",
    product: "Product",
    developers: "Developers",
    company: "Company",
    contactSales: "Contact sales",
    support: "Support",
    security: "Security",
    builtWith: "Built with marquekey",
    compare: "Compare",
    cloud: "Cloud",
    enterprise: "Enterprise",
    install: "Install",
    openSource: "Open source",
    blog: "Blog",
    changelog: "Changelog",
    contact: "Contact",
    brand: "Brand kit",
    legal: "Legal",
    terms: "Terms",
    privacy: "Privacy",
    cookies: "Cookies",
    license: "Apache 2.0, with enterprise features under their own license.",
  },
} as const;

export type LayoutCopy = Widen<typeof en>;

const es: LayoutCopy = {
  skipToContent: "Saltar al contenido",
  brandLabel: "Inicio de marquekey",
  mainNavigation: "Principal",
  mobileNavigation: "Menú",
  openMenu: "Abrir menú",
  closeMenu: "Cerrar menú",
  getStarted: "Empezar",
  signIn: "Iniciar sesión",
  language: "Idioma",
  nav: { product: "Producto", useCases: "Casos de uso", format: "Formato", pricing: "Precios" },
  docs: "Documentación",
  repo: "GitHub",
  sponsors: "Patrocinadores",
  footer: {
    tagline: "Licencias para software que corre en la infraestructura de tu cliente.",
    howItWorks: "Cómo funciona",
    quickstart: "Inicio rápido",
    product: "Producto",
    developers: "Desarrolladores",
    company: "Empresa",
    contactSales: "Contactar a ventas",
    support: "Soporte",
    security: "Seguridad",
    builtWith: "Hecho con marquekey",
    compare: "Comparar",
    cloud: "Cloud",
    enterprise: "Enterprise",
    install: "Instalar",
    openSource: "Código abierto",
    blog: "Blog",
    changelog: "Novedades",
    contact: "Contacto",
    brand: "Kit de marca",
    legal: "Legal",
    terms: "Términos",
    privacy: "Privacidad",
    cookies: "Cookies",
    license: "Apache 2.0, con funciones empresariales bajo su propia licencia.",
  },
};

const ptBR: LayoutCopy = {
  skipToContent: "Ir para o conteúdo",
  brandLabel: "Página inicial do marquekey",
  mainNavigation: "Principal",
  mobileNavigation: "Menu",
  openMenu: "Abrir menu",
  closeMenu: "Fechar menu",
  getStarted: "Começar",
  signIn: "Entrar",
  language: "Idioma",
  nav: { product: "Produto", useCases: "Casos de uso", format: "Formato", pricing: "Preços" },
  docs: "Documentação",
  repo: "GitHub",
  sponsors: "Patrocinadores",
  footer: {
    tagline: "Licenciamento para software que roda na infraestrutura do seu cliente.",
    howItWorks: "Como funciona",
    quickstart: "Início rápido",
    product: "Produto",
    developers: "Desenvolvedores",
    company: "Empresa",
    contactSales: "Falar com vendas",
    support: "Suporte",
    security: "Segurança",
    builtWith: "Feito com marquekey",
    compare: "Comparar",
    cloud: "Cloud",
    enterprise: "Enterprise",
    install: "Instalar",
    openSource: "Código aberto",
    blog: "Blog",
    changelog: "Novidades",
    contact: "Contato",
    brand: "Kit de marca",
    legal: "Legal",
    terms: "Termos",
    privacy: "Privacidade",
    cookies: "Cookies",
    license: "Apache 2.0, com recursos corporativos sob licença própria.",
  },
};

export const layoutCopy: LocalizedCopy<LayoutCopy> = { en, es, "pt-BR": ptBR };

type Link = { label: string; href: string; contactSales?: string };

export function layoutLinks(locale: LocaleCode) {
  const copy = layoutCopy[locale];
  const home = (hash: string) => `${localePath(locale)}${hash}`;
  const page = (route: string) => localePath(locale, route);
  const english = (route: string) => localePath("en", route);
  const nav: Link[] = [
    { label: copy.nav.product, href: page("product") },
    { label: copy.nav.useCases, href: page("use-cases") },
    { label: copy.nav.format, href: page("format") },
    { label: copy.nav.pricing, href: page("pricing") },
  ];
  const docs: Link = { label: copy.docs, href: siteConfig.docsUrl };
  const sponsors: Link = { label: copy.sponsors, href: page("sponsors") };
  const repo: Link = { label: copy.repo, href: siteConfig.repoUrl };
  const columns: { title: string; links: Link[] }[] = [
    {
      title: copy.footer.product,
      links: [
        { label: copy.footer.howItWorks, href: page("how-it-works") },
        { label: copy.nav.useCases, href: page("use-cases") },
        { label: copy.nav.format, href: page("format") },
        { label: copy.nav.pricing, href: page("pricing") },
        { label: copy.footer.compare, href: page("compare") },
        { label: copy.footer.enterprise, href: page("enterprise") },
        { label: copy.footer.cloud, href: page(siteConfig.cloudRoute) },
      ],
    },
    {
      title: copy.footer.developers,
      links: [
        docs,
        { label: copy.footer.quickstart, href: siteConfig.quickstartUrl },
        { label: copy.footer.install, href: page("install") },
        repo,
        { label: copy.footer.openSource, href: page("open-source") },
        sponsors,
      ],
    },
    {
      title: copy.footer.company,
      links: [
        { label: copy.footer.builtWith, href: page("built-with") },
        { label: copy.footer.blog, href: english("blog") },
        { label: copy.footer.changelog, href: english("changelog") },
        { label: copy.footer.contact, href: page("contact") },
        { label: copy.footer.contactSales, href: `mailto:${siteConfig.salesEmail}`, contactSales: "footer" },
        { label: copy.footer.support, href: `mailto:${siteConfig.supportEmail}` },
        { label: copy.footer.security, href: page("security") },
        { label: copy.footer.brand, href: page("brand") },
      ],
    },
    {
      title: copy.footer.legal,
      links: [
        { label: copy.footer.terms, href: english("legal/terms") },
        { label: copy.footer.privacy, href: english("legal/privacy") },
        { label: copy.footer.cookies, href: english("legal/cookies") },
      ],
    },
  ];
  return { nav, docs, sponsors, repo, columns, getStarted: home("#get-started"), home: localePath(locale) };
}

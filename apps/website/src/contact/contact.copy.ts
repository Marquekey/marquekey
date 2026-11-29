import type { LocalizedCopy } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const en: ArticleCopy = {
  seo: {
    title: "Contact · marquekey",
    description:
      "Talk to the marquekey sales team, ask for support or report a security issue. Who to write to and how fast we answer.",
  },
  title: "Talk to a person.",
  lead: "Tell us what you sell and how your customers run it. A person on our team will reply.",
  sections: [
    {
      id: "sales",
      title: "Sales",
      paragraphs: ["Questions about Enterprise, Cloud or a contract. Use the form, or write to us."],
      links: [{ label: siteConfig.salesEmail, href: `mailto:${siteConfig.salesEmail}` }],
    },
    {
      id: "support",
      title: "Support",
      paragraphs: ["Help with an install or an integration."],
      links: [{ label: siteConfig.supportEmail, href: `mailto:${siteConfig.supportEmail}` }],
    },
    {
      id: "security",
      title: "Security",
      paragraphs: ["To report a vulnerability, write here and do not open a public issue."],
      links: [{ label: siteConfig.securityEmail, href: `mailto:${siteConfig.securityEmail}` }],
    },
  ],
  cta: {
    title: "Prefer a form?",
    primary: { label: "Contact sales", contactSales: "contact", interest: "self-hosted-enterprise" },
  },
};

const es: ArticleCopy = {
  seo: {
    title: "Contacto · marquekey",
    description:
      "Habla con ventas de marquekey, pide soporte o reporta un problema de seguridad. A quién escribir y qué tan rápido respondemos.",
  },
  title: "Habla con una persona.",
  lead: "Cuéntanos qué vendes y cómo lo ejecutan tus clientes. Una persona de nuestro equipo te responderá.",
  sections: [
    {
      id: "sales",
      title: "Ventas",
      paragraphs: ["Preguntas sobre Enterprise, Cloud o un contrato. Usa el formulario, o escríbenos."],
      links: [{ label: siteConfig.salesEmail, href: `mailto:${siteConfig.salesEmail}` }],
    },
    {
      id: "support",
      title: "Soporte",
      paragraphs: ["Ayuda con una instalación o una integración."],
      links: [{ label: siteConfig.supportEmail, href: `mailto:${siteConfig.supportEmail}` }],
    },
    {
      id: "security",
      title: "Seguridad",
      paragraphs: ["Para reportar una vulnerabilidad, escribe aquí y no abras un issue público."],
      links: [{ label: siteConfig.securityEmail, href: `mailto:${siteConfig.securityEmail}` }],
    },
  ],
  cta: {
    title: "¿Prefieres un formulario?",
    primary: { label: "Contactar a ventas", contactSales: "contact", interest: "self-hosted-enterprise" },
  },
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Contato · marquekey",
    description:
      "Fale com as vendas do marquekey, peça suporte ou reporte um problema de segurança. Para quem escrever e em quanto tempo respondemos.",
  },
  title: "Fale com uma pessoa.",
  lead: "Conte o que você vende e como seus clientes executam. Uma pessoa da nossa equipe vai responder.",
  sections: [
    {
      id: "sales",
      title: "Vendas",
      paragraphs: ["Perguntas sobre Enterprise, Cloud ou um contrato. Use o formulário, ou escreva para nós."],
      links: [{ label: siteConfig.salesEmail, href: `mailto:${siteConfig.salesEmail}` }],
    },
    {
      id: "support",
      title: "Suporte",
      paragraphs: ["Ajuda com uma instalação ou uma integração."],
      links: [{ label: siteConfig.supportEmail, href: `mailto:${siteConfig.supportEmail}` }],
    },
    {
      id: "security",
      title: "Segurança",
      paragraphs: ["Para reportar uma vulnerabilidade, escreva aqui e não abra uma issue pública."],
      links: [{ label: siteConfig.securityEmail, href: `mailto:${siteConfig.securityEmail}` }],
    },
  ],
  cta: {
    title: "Prefere um formulário?",
    primary: { label: "Falar com vendas", contactSales: "contact", interest: "self-hosted-enterprise" },
  },
};

export const contactCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

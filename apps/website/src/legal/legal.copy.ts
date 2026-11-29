import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy, ArticleSection } from "../layout/layout.article.ts";

export const legalSlugs = ["terms", "privacy", "cookies"] as const;
export type LegalSlug = (typeof legalSlugs)[number];

export const LEGAL_DRAFT_MARKER = "[BORRADOR PENDIENTE DEL ABOGADO]";

const draft: ArticleSection = {
  id: "status",
  title: "Status of this text",
  paragraphs: [
    "This text is a draft and is not final. It will be replaced by the wording of a lawyer before the public launch.",
  ],
  marker: LEGAL_DRAFT_MARKER,
};

export const legalCopy: Record<LegalSlug, ArticleCopy> = {
  terms: {
    seo: {
      title: "Terms · marquekey",
      description:
        "The terms for using the marquekey website, the software, marquekey Cloud and enterprise licenses. Draft pending review by a lawyer.",
    },
    title: "Terms",
    lead: "What applies when you use the marquekey website, the software and marquekey Cloud.",
    sections: [
      draft,
      {
        id: "software",
        title: "The software",
        paragraphs: [
          "The code is licensed under the Apache License 2.0, except the folders named enterprise, which are under the Marquekey Enterprise License. The license format has its own licenses. Those license texts are the terms of use of the software.",
        ],
        links: [{ label: "LICENSE.md", href: `${siteConfig.repoUrl}/blob/main/LICENSE.md` }],
      },
      {
        id: "cloud",
        title: "marquekey Cloud and enterprise licenses",
        paragraphs: [
          "The terms of marquekey Cloud, of enterprise licenses and of the service level are written by the lawyer.",
        ],
        marker: "[TEXTO DEL ABOGADO PENDIENTE]",
      },
      {
        id: "website",
        title: "This website",
        paragraphs: [
          "The website is information about the product. Claims about other products quote their sources and the day we checked them.",
        ],
      },
    ],
  },
  privacy: {
    seo: {
      title: "Privacy · marquekey",
      description:
        "What data the marquekey website handles: no analytics, no cookies, no telemetry, and what the contact form sends. Draft pending review by a lawyer.",
    },
    title: "Privacy",
    lead: "This site has no analytics, no cookies and no telemetry.",
    sections: [
      draft,
      {
        id: "none",
        title: "What we do not do",
        items: [
          "We do not use analytics, advertising or tracking pixels.",
          "We do not set cookies.",
          "The marquekey server has no telemetry and does not report anything home.",
        ],
      },
      {
        id: "logs",
        title: "Access logs",
        paragraphs: [
          "The static server that serves this site is configured not to record the address of visitors. The platform that hosts it keeps the access logs of its proxy.",
        ],
        marker: "[RETENCION DE LOGS PENDIENTE]",
      },
      {
        id: "form",
        title: "The sales form",
        paragraphs: [
          "Contact sales opens a form. When you open it, the page loads Cloudflare Turnstile to tell people from bots. What you send is delivered to our sales team in Slack and by email and is not stored in a database.",
          "The server counts requests per address in memory to limit abuse, and that count is lost when the server restarts.",
        ],
      },
      {
        id: "links",
        title: "Links to other sites",
        paragraphs: [
          "This site links to documentation, GitHub and other sites. Their privacy practices are their own.",
        ],
      },
      {
        id: "contact",
        title: "Questions",
        links: [{ label: siteConfig.supportEmail, href: `mailto:${siteConfig.supportEmail}` }],
      },
    ],
  },
  cookies: {
    seo: {
      title: "Cookies · marquekey",
      description:
        "marquekey.com does not set cookies. It stores one preference in your browser if you pause animations. Draft pending review by a lawyer.",
    },
    title: "Cookies",
    lead: "This site does not set cookies.",
    sections: [
      draft,
      {
        id: "storage",
        title: "What is stored in your browser",
        paragraphs: [
          "If you press the button that pauses animations, the site remembers your choice in your browser's local storage. It is never sent to a server.",
        ],
      },
      {
        id: "third",
        title: "Third parties",
        paragraphs: ["The only third-party piece is Cloudflare Turnstile, which loads when you open the sales form."],
      },
    ],
  },
};

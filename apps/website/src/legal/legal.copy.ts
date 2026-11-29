import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy, ArticleSection } from "../layout/layout.article.ts";

export const legalSlugs = ["terms", "privacy", "cookies"] as const;
export type LegalSlug = (typeof legalSlugs)[number];

export const LEGAL_OWNER = "Narciso Nunez";

const owner: ArticleSection = {
  id: "owner",
  title: "Who provides marquekey",
  paragraphs: [`marquekey, this website and marquekey Cloud are provided by ${LEGAL_OWNER}.`],
};

export const legalCopy: Record<LegalSlug, ArticleCopy> = {
  terms: {
    seo: {
      title: "Terms · marquekey",
      description: "The terms for using the marquekey website, the software, marquekey Cloud and enterprise licenses.",
    },
    title: "Terms",
    lead: "What applies when you use the marquekey website, the software and marquekey Cloud.",
    sections: [
      owner,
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
          "marquekey Cloud and enterprise licenses are sold under the order or agreement signed with each customer, which sets the price, the term and the service level.",
          "Until a customer signs one, the software is used as the open source license says: as is, without warranty.",
        ],
        links: [{ label: siteConfig.salesEmail, href: `mailto:${siteConfig.salesEmail}` }],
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
      description: "What data the marquekey website handles: no analytics, no cookies and no telemetry.",
    },
    title: "Privacy",
    lead: "This site has no analytics, no cookies and no telemetry.",
    sections: [
      owner,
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
        paragraphs: ["The servers that serve this site do not keep access logs with the address of visitors."],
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
      description: "marquekey.com does not set cookies and stores nothing in your browser.",
    },
    title: "Cookies",
    lead: "This site does not set cookies.",
    sections: [
      owner,
      {
        id: "storage",
        title: "What is stored in your browser",
        paragraphs: ["Nothing. The site does not use cookies, local storage or any other browser storage."],
      },
      {
        id: "third",
        title: "Third parties",
        paragraphs: ["This site loads nothing from third parties."],
      },
    ],
  },
};

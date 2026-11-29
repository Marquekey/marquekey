export type ArticleLink = { label: string; href: string };

export type ArticleSection = {
  id: string;
  title: string;
  lead?: string;
  paragraphs?: readonly string[];
  items?: readonly string[];
  cards?: readonly { name: string; body: string }[];
  code?: string;
  links?: readonly ArticleLink[];
  marker?: string;
};

export type ArticleAction = { label: string; href?: string; contactSales?: string; interest?: string; plan?: string };

export type ArticleCopy = {
  seo: { title: string; description: string };
  title: string;
  lead: string;
  sections: readonly ArticleSection[];
  cta?: { title: string; body?: string; primary: ArticleAction; secondary?: ArticleAction };
};

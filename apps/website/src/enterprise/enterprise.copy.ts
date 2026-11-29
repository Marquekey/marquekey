import type { LocalizedCopy } from "../infra/i18n.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const en: ArticleCopy = {
  seo: {
    title: "Enterprise · marquekey",
    description:
      "What marquekey Enterprise adds as you grow: resellers, SSO, high availability, KMS, floating licenses and more. How to buy it and what support it includes.",
  },
  title: "What you add when you grow.",
  lead: "Community is a complete product to sell with your brand. Enterprise adds what a larger vendor, or one with a reseller channel, needs.",
  sections: [
    {
      id: "capabilities",
      title: "What Enterprise adds",
      lead: "Each capability turns on with your marquekey license. Without a license they are off and nothing is deleted.",
    },
    {
      id: "buy",
      title: "How to buy it",
      paragraphs: [
        "Team, Business and Custom go through our sales team: tell us what you sell and we will send you a quote.",
        "Your enterprise license is a key issued by marquekey.",
      ],
    },
    {
      id: "support",
      title: "Support",
      items: [
        "Community: help from the community.",
        "Team: email support with a 72 hour response.",
        "Business: email support with a 24 hour response.",
        "Custom: a direct channel, an SLA and custom development.",
      ],
    },
  ],
  cta: {
    title: "Tell us what you sell.",
    body: "We will point you to the edition that fits.",
    primary: { label: "Contact sales", contactSales: "enterprise", plan: "custom" },
    secondary: { label: "See pricing", href: "/pricing" },
  },
};

const es: ArticleCopy = {
  seo: {
    title: "Edición Enterprise · marquekey",
    description:
      "Qué suma marquekey Enterprise al crecer: revendedores, SSO, alta disponibilidad, KMS, licencias flotantes y más. Cómo se compra y qué soporte incluye.",
  },
  title: "Lo que sumas cuando creces.",
  lead: "Community es un producto completo para vender con tu marca. Enterprise suma lo que necesita un vendor más grande, o con un canal de revendedores.",
  sections: [
    {
      id: "capabilities",
      title: "Qué suma Enterprise",
      lead: "Cada capability se enciende con tu licencia de marquekey. Sin licencia se apagan y no se borra nada.",
    },
    {
      id: "buy",
      title: "Cómo se compra",
      paragraphs: [
        "Team, Business y A medida pasan por nuestro equipo de ventas: cuéntanos qué vendes y te enviamos una cotización.",
        "Tu licencia enterprise es una key emitida por marquekey.",
      ],
    },
    {
      id: "support",
      title: "Soporte",
      items: [
        "Community: ayuda de la comunidad.",
        "Team: soporte por email con respuesta en 72 horas.",
        "Business: soporte por email con respuesta en 24 horas.",
        "A medida: un canal directo, un SLA y desarrollo a pedido.",
      ],
    },
  ],
  cta: {
    title: "Cuéntanos qué vendes.",
    body: "Te indicamos la edición que encaja.",
    primary: { label: "Contactar a ventas", contactSales: "enterprise", plan: "custom" },
    secondary: { label: "Ver precios", href: "/es/pricing" },
  },
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Edição Enterprise · marquekey",
    description:
      "O que o marquekey Enterprise soma ao crescer: revendedores, SSO, alta disponibilidade, KMS, licenças flutuantes e mais. Como comprar e que suporte inclui.",
  },
  title: "O que você soma quando cresce.",
  lead: "O Community é um produto completo para vender com a sua marca. O Enterprise soma o que um vendor maior, ou com um canal de revendedores, precisa.",
  sections: [
    {
      id: "capabilities",
      title: "O que o Enterprise soma",
      lead: "Cada capability liga com a sua licença do marquekey. Sem licença elas se desligam e nada é apagado.",
    },
    {
      id: "buy",
      title: "Como comprar",
      paragraphs: [
        "Team, Business e Sob medida passam pela nossa equipe de vendas: conte o que você vende e enviamos uma cotação.",
        "Sua licença enterprise é uma key emitida pelo marquekey.",
      ],
    },
    {
      id: "support",
      title: "Suporte",
      items: [
        "Community: ajuda da comunidade.",
        "Team: suporte por email com resposta em 72 horas.",
        "Business: suporte por email com resposta em 24 horas.",
        "Sob medida: um canal direto, um SLA e desenvolvimento sob demanda.",
      ],
    },
  ],
  cta: {
    title: "Conte o que você vende.",
    body: "Indicamos a edição que se encaixa.",
    primary: { label: "Falar com vendas", contactSales: "enterprise", plan: "custom" },
    secondary: { label: "Ver preços", href: "/pt-br/pricing" },
  },
};

export const enterpriseCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

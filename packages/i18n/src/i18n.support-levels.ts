import type { Locale } from "./i18n.locales.ts";

export interface SupportLevelText {
  name: string;
  channels: string;
  firstResponse: { s1: string; s2: string; s3: string } | null;
  includes: string[];
}

export interface SupportLevelTemplate {
  key: string;
  rank: number;
  text: Record<Locale, SupportLevelText>;
}

export const SUPPORT_LEVEL_TEMPLATE: readonly SupportLevelTemplate[] = [
  {
    key: "community",
    rank: 0,
    text: {
      en: {
        name: "Community",
        channels: "Docs, community forum and security advisories",
        firstResponse: null,
        includes: ["Documentation", "Community forum", "Security advisories"],
      },
      es: {
        name: "Comunidad",
        channels: "Documentación, foro de la comunidad y avisos de seguridad",
        firstResponse: null,
        includes: ["Documentación", "Foro de la comunidad", "Avisos de seguridad"],
      },
      "pt-BR": {
        name: "Comunidade",
        channels: "Documentação, fórum da comunidade e avisos de segurança",
        firstResponse: null,
        includes: ["Documentação", "Fórum da comunidade", "Avisos de segurança"],
      },
    },
  },
  {
    key: "standard",
    rank: 1,
    text: {
      en: {
        name: "Standard",
        channels: "Email",
        firstResponse: { s1: "1 business day", s2: "2 business days", s3: "3 business days" },
        includes: ["Product defects and how-to questions in business hours", "2 named contacts"],
      },
      es: {
        name: "Estándar",
        channels: "Email",
        firstResponse: { s1: "1 día hábil", s2: "2 días hábiles", s3: "3 días hábiles" },
        includes: ["Defectos del producto y consultas de uso en horario laboral", "2 contactos nombrados"],
      },
      "pt-BR": {
        name: "Padrão",
        channels: "Email",
        firstResponse: { s1: "1 dia útil", s2: "2 dias úteis", s3: "3 dias úteis" },
        includes: ["Defeitos do produto e dúvidas de uso em horário comercial", "2 contatos nomeados"],
      },
    },
  },
  {
    key: "priority",
    rank: 2,
    text: {
      en: {
        name: "Priority",
        channels: "Email and portal",
        firstResponse: { s1: "8 business hours", s2: "1 business day", s3: "2 business days" },
        includes: ["Everything in Standard", "Upgrade assistance", "5 named contacts"],
      },
      es: {
        name: "Prioritario",
        channels: "Email y portal",
        firstResponse: { s1: "8 horas hábiles", s2: "1 día hábil", s3: "2 días hábiles" },
        includes: ["Todo lo de Estándar", "Ayuda con las actualizaciones", "5 contactos nombrados"],
      },
      "pt-BR": {
        name: "Prioritário",
        channels: "Email e portal",
        firstResponse: { s1: "8 horas úteis", s2: "1 dia útil", s3: "2 dias úteis" },
        includes: ["Tudo do Padrão", "Ajuda com as atualizações", "5 contatos nomeados"],
      },
    },
  },
  {
    key: "business",
    rank: 3,
    text: {
      en: {
        name: "Business",
        channels: "Email, portal and meetings",
        firstResponse: { s1: "4 hours, 24x7", s2: "8 hours", s3: "1 business day" },
        includes: [
          "Everything in Priority",
          "Escalation to the engineering team",
          "Onboarding meeting",
          "Quarterly review",
          "Yearly architecture and security review",
        ],
      },
      es: {
        name: "Business",
        channels: "Email, portal y reuniones",
        firstResponse: { s1: "4 horas, 24x7", s2: "8 horas", s3: "1 día hábil" },
        includes: [
          "Todo lo de Prioritario",
          "Escalamiento al equipo de ingeniería",
          "Reunión de incorporación",
          "Revisión trimestral",
          "Revisión anual de arquitectura y seguridad",
        ],
      },
      "pt-BR": {
        name: "Business",
        channels: "Email, portal e reuniões",
        firstResponse: { s1: "4 horas, 24x7", s2: "8 horas", s3: "1 dia útil" },
        includes: [
          "Tudo do Prioritário",
          "Escalonamento para a equipe de engenharia",
          "Reunião de onboarding",
          "Revisão trimestral",
          "Revisão anual de arquitetura e segurança",
        ],
      },
    },
  },
  {
    key: "enterprise",
    rank: 4,
    text: {
      en: {
        name: "Enterprise",
        channels: "Email, portal, meetings and a shared Slack or Teams channel",
        firstResponse: { s1: "1 hour, 24x7", s2: "4 hours", s3: "8 hours" },
        includes: [
          "Everything in Business",
          "Shared Slack or Teams channel",
          "Prioritized code fixes with a hotfix or backport to your version",
          "Feature requests prioritized when they fit the roadmap",
          "Assigned engineer",
          "Quarterly roadmap review",
          "Advance notice of vulnerabilities",
        ],
      },
      es: {
        name: "Enterprise",
        channels: "Email, portal, reuniones y un canal compartido de Slack o Teams",
        firstResponse: { s1: "1 hora, 24x7", s2: "4 horas", s3: "8 horas" },
        includes: [
          "Todo lo de Business",
          "Canal compartido de Slack o Teams",
          "Correcciones de código priorizadas con hotfix o backport a tu versión",
          "Pedidos de funciones priorizados cuando encajan en el roadmap",
          "Ingeniero asignado",
          "Revisión trimestral del roadmap",
          "Aviso anticipado de vulnerabilidades",
        ],
      },
      "pt-BR": {
        name: "Enterprise",
        channels: "Email, portal, reuniões e um canal compartilhado de Slack ou Teams",
        firstResponse: { s1: "1 hora, 24x7", s2: "4 horas", s3: "8 horas" },
        includes: [
          "Tudo do Business",
          "Canal compartilhado de Slack ou Teams",
          "Correções de código priorizadas com hotfix ou backport para a sua versão",
          "Pedidos de funcionalidades priorizados quando cabem no roadmap",
          "Engenheiro designado",
          "Revisão trimestral do roadmap",
          "Aviso antecipado de vulnerabilidades",
        ],
      },
    },
  },
];

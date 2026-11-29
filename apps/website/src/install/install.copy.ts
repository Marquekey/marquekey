import type { LocalizedCopy } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const en: ArticleCopy = {
  seo: {
    title: "Install marquekey",
    description:
      "Install the marquekey server, dashboard, store and portal on a Linux server with one command, or try it on your machine with no server at all.",
  },
  title: "One command. Then issue a license.",
  lead: "The installer brings up the server, the dashboard, the store, the portal and Postgres on a Linux server with Docker.",
  sections: [
    {
      id: "install",
      title: "Install it on a server",
      code: siteConfig.installCommand,
      items: [
        "A Linux server with Docker Engine 24 or later.",
        "It uses the Postgres it installs, or a database of yours. There is no Redis.",
        "Pass --domain and Caddy ends TLS for you. Everything lives in /opt/marquekey, and marquekey-admin runs updates and restores.",
      ],
      links: [{ label: "Read the install guide", href: siteConfig.installDocsUrl }],
    },
    {
      id: "try",
      title: "Or try it without a server",
      lead: "marquekey dev starts a license server on your machine, with its own development root, and prints a license key. It needs no account, no database and no network.",
      code: siteConfig.devCommand,
    },
    {
      id: "next",
      title: "Then",
      links: [
        { label: "Follow the quickstart for your language", href: siteConfig.quickstartUrl },
        { label: "Prefer not to run a server? See marquekey Cloud", href: "/cloud" },
      ],
    },
  ],
};

const es: ArticleCopy = {
  seo: {
    title: "Instalar marquekey",
    description:
      "Instala el servidor, el dashboard, la tienda y el portal de marquekey en un servidor Linux con un comando, o pruébalo en tu máquina sin servidor.",
  },
  title: "Un comando. Después emite una licencia.",
  lead: "El instalador levanta el servidor, el dashboard, la tienda, el portal y Postgres en un servidor Linux con Docker.",
  sections: [
    {
      id: "install",
      title: "Instálalo en un servidor",
      code: siteConfig.installCommand,
      items: [
        "Un servidor Linux con Docker Engine 24 o posterior.",
        "Usa el Postgres que instala, o una base tuya. No hay Redis.",
        "Pasa --domain y Caddy termina el TLS por ti. Todo vive en /opt/marquekey, y marquekey-admin corre las actualizaciones y las restauraciones.",
      ],
      links: [{ label: "Leer la guía de instalación", href: siteConfig.installDocsUrl }],
    },
    {
      id: "try",
      title: "O pruébalo sin servidor",
      lead: "marquekey dev levanta un servidor de licencias en tu máquina, con su propia raíz de desarrollo, e imprime una license key. No necesita cuenta, base de datos ni red.",
      code: siteConfig.devCommand,
    },
    {
      id: "next",
      title: "Después",
      links: [
        { label: "Sigue el inicio rápido de tu lenguaje", href: siteConfig.quickstartUrl },
        { label: "¿Prefieres no operar un servidor? Mira marquekey Cloud", href: "/es/cloud" },
      ],
    },
  ],
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Instalar o marquekey",
    description:
      "Instale o servidor, o dashboard, a loja e o portal do marquekey em um servidor Linux com um comando, ou teste na sua máquina sem servidor.",
  },
  title: "Um comando. Depois emita uma licença.",
  lead: "O instalador sobe o servidor, o dashboard, a loja, o portal e o Postgres em um servidor Linux com Docker.",
  sections: [
    {
      id: "install",
      title: "Instale em um servidor",
      code: siteConfig.installCommand,
      items: [
        "Um servidor Linux com Docker Engine 24 ou posterior.",
        "Usa o Postgres que ele instala, ou um banco seu. Não há Redis.",
        "Passe --domain e o Caddy termina o TLS para você. Tudo vive em /opt/marquekey, e o marquekey-admin roda atualizações e restaurações.",
      ],
      links: [{ label: "Ler o guia de instalação", href: siteConfig.installDocsUrl }],
    },
    {
      id: "try",
      title: "Ou teste sem servidor",
      lead: "O marquekey dev sobe um servidor de licenças na sua máquina, com sua própria raiz de desenvolvimento, e imprime uma license key. Não precisa de conta, banco de dados nem rede.",
      code: siteConfig.devCommand,
    },
    {
      id: "next",
      title: "Depois",
      links: [
        { label: "Siga o início rápido da sua linguagem", href: siteConfig.quickstartUrl },
        { label: "Prefere não operar um servidor? Veja o marquekey Cloud", href: "/pt-br/cloud" },
      ],
    },
  ],
};

export const installCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

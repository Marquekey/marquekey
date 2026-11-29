import type { LocalizedCopy } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const repo = siteConfig.repoUrl;

const en: ArticleCopy = {
  seo: {
    title: "Open source · marquekey",
    description:
      "marquekey is Apache 2.0, with enterprise folders under their own license. How contributions work, what the DCO is and how the format is licensed.",
  },
  title: "Open source, with a clear line.",
  lead: "The code is Apache 2.0. A few folders hold enterprise features under their own license, and the license format has its own open licenses.",
  sections: [
    {
      id: "code",
      title: "The code",
      paragraphs: [
        "Everything in the repository is Apache 2.0, except the folders named enterprise.",
        "The SDKs, the format, the contracts and the CLI are Apache with no exceptions and never contain enterprise code.",
      ],
      links: [
        { label: "Repository", href: repo },
        { label: "LICENSE.md", href: `${repo}/blob/main/LICENSE.md` },
      ],
    },
    {
      id: "enterprise",
      title: "What is in enterprise",
      paragraphs: [
        "Every file inside a folder named enterprise is under the Marquekey Enterprise License. Using it in production needs a marquekey license key that includes the capability.",
        "Without a license those capabilities are off and nothing is deleted.",
      ],
      links: [{ label: "LICENSE_ENTERPRISE.md", href: `${repo}/blob/main/LICENSE_ENTERPRISE.md` }],
    },
    {
      id: "contribute",
      title: "How to contribute",
      items: [
        "There is no CLA. Each commit carries a Signed-off-by line that certifies the Developer Certificate of Origin (DCO).",
        "Changes to enterprise folders from outside are not accepted in v1. Open an issue with your request and we implement it.",
      ],
      links: [{ label: "CONTRIBUTING.md", href: `${repo}/blob/main/CONTRIBUTING.md` }],
    },
    {
      id: "format",
      title: "The license format",
      paragraphs: [
        "The specification is CC BY 4.0, the test vectors are CC0 1.0 and the reference verifiers are Apache 2.0, so anyone can implement the format.",
      ],
    },
  ],
  cta: { title: "Read the code.", primary: { label: "Open the repository", href: repo } },
};

const es: ArticleCopy = {
  seo: {
    title: "Código abierto · marquekey",
    description:
      "marquekey es Apache 2.0, con carpetas enterprise bajo su propia licencia. Cómo se contribuye, qué es el DCO y cómo se licencia el formato.",
  },
  title: "Código abierto, con una línea clara.",
  lead: "El código es Apache 2.0. Unas pocas carpetas tienen features enterprise bajo su propia licencia, y el formato de licencias tiene sus propias licencias abiertas.",
  sections: [
    {
      id: "code",
      title: "El código",
      paragraphs: [
        "Todo lo del repositorio es Apache 2.0, salvo las carpetas llamadas enterprise.",
        "Los SDKs, el formato, los contratos y el CLI son Apache sin excepciones y nunca contienen código enterprise.",
      ],
      links: [
        { label: "Repositorio", href: repo },
        { label: "LICENSE.md", href: `${repo}/blob/main/LICENSE.md` },
      ],
    },
    {
      id: "enterprise",
      title: "Qué hay en enterprise",
      paragraphs: [
        "Todo archivo dentro de una carpeta llamada enterprise está bajo la Marquekey Enterprise License. Usarlo en producción exige una license key de marquekey que incluya la capability.",
        "Sin licencia esas capabilities se apagan y no se borra nada.",
      ],
      links: [{ label: "LICENSE_ENTERPRISE.md", href: `${repo}/blob/main/LICENSE_ENTERPRISE.md` }],
    },
    {
      id: "contribute",
      title: "Cómo contribuir",
      items: [
        "No hay CLA. Cada commit lleva una línea Signed-off-by que certifica el Developer Certificate of Origin (DCO).",
        "En la v1 no se aceptan cambios externos a las carpetas enterprise. Abre un issue con tu pedido y lo implementamos nosotros.",
      ],
      links: [{ label: "CONTRIBUTING.md", href: `${repo}/blob/main/CONTRIBUTING.md` }],
    },
    {
      id: "format",
      title: "El formato de licencias",
      paragraphs: [
        "La especificación es CC BY 4.0, los test vectors son CC0 1.0 y los verificadores de referencia son Apache 2.0, así que cualquiera puede implementar el formato.",
      ],
    },
  ],
  cta: { title: "Lee el código.", primary: { label: "Abrir el repositorio", href: repo } },
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Código aberto · marquekey",
    description:
      "O marquekey é Apache 2.0, com pastas enterprise sob licença própria. Como contribuir, o que é o DCO e como o formato é licenciado.",
  },
  title: "Código aberto, com uma linha clara.",
  lead: "O código é Apache 2.0. Poucas pastas têm recursos enterprise sob licença própria, e o formato de licenças tem suas próprias licenças abertas.",
  sections: [
    {
      id: "code",
      title: "O código",
      paragraphs: [
        "Tudo no repositório é Apache 2.0, exceto as pastas chamadas enterprise.",
        "Os SDKs, o formato, os contratos e o CLI são Apache sem exceções e nunca contêm código enterprise.",
      ],
      links: [
        { label: "Repositório", href: repo },
        { label: "LICENSE.md", href: `${repo}/blob/main/LICENSE.md` },
      ],
    },
    {
      id: "enterprise",
      title: "O que há em enterprise",
      paragraphs: [
        "Todo arquivo dentro de uma pasta chamada enterprise está sob a Marquekey Enterprise License. Usá-lo em produção exige uma license key do marquekey que inclua a capability.",
        "Sem licença essas capabilities se desligam e nada é apagado.",
      ],
      links: [{ label: "LICENSE_ENTERPRISE.md", href: `${repo}/blob/main/LICENSE_ENTERPRISE.md` }],
    },
    {
      id: "contribute",
      title: "Como contribuir",
      items: [
        "Não há CLA. Cada commit leva uma linha Signed-off-by que certifica o Developer Certificate of Origin (DCO).",
        "Na v1 não se aceitam mudanças externas nas pastas enterprise. Abra uma issue com seu pedido e nós implementamos.",
      ],
      links: [{ label: "CONTRIBUTING.md", href: `${repo}/blob/main/CONTRIBUTING.md` }],
    },
    {
      id: "format",
      title: "O formato de licenças",
      paragraphs: [
        "A especificação é CC BY 4.0, os test vectors são CC0 1.0 e os verificadores de referência são Apache 2.0, então qualquer pessoa pode implementar o formato.",
      ],
    },
  ],
  cta: { title: "Leia o código.", primary: { label: "Abrir o repositório", href: repo } },
};

export const openSourceCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

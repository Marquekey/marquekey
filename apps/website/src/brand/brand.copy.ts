import type { LocalizedCopy } from "../infra/i18n.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const en: ArticleCopy = {
  seo: {
    title: "Brand kit · marquekey",
    description: "The marquekey logo, colors and rules of use for press, partners and vendors that mention marquekey.",
  },
  title: "Brand kit.",
  lead: "The current logo and the rules to use it. The logo is temporary and may change before it is final.",
  sections: [
    {
      id: "logo",
      title: "Logo",
      paragraphs: ["A shield with a key. The mark is ink with a blue eye."],
      links: [{ label: "Download the mark (SVG)", href: "/favicon.v1.svg" }],
    },
    {
      id: "colors",
      title: "Colors",
      items: ["Ink: #121417", "Accent blue: #2F6FD8"],
    },
    {
      id: "rules",
      title: "Rules of use",
      items: [
        "Write the name in lowercase: marquekey. Only the SDK identifier keeps its capital, Marquekey.load, because it is code.",
        "Do not change the colors, stretch, rotate or add effects to the mark.",
        "Do not suggest that marquekey endorses your product without asking us.",
        "Ask before using the mark on a product page or a package.",
      ],
    },
  ],
};

const es: ArticleCopy = {
  seo: {
    title: "Kit de marca · marquekey",
    description:
      "El logo de marquekey, sus colores y las reglas de uso para prensa, partners y vendors que mencionan a marquekey.",
  },
  title: "Kit de marca.",
  lead: "El logo vigente y las reglas para usarlo. El logo es temporal y puede cambiar antes de ser el definitivo.",
  sections: [
    {
      id: "logo",
      title: "Logo",
      paragraphs: ["Un escudo con una llave. La marca es tinta con un ojo azul."],
      links: [{ label: "Descargar la marca (SVG)", href: "/favicon.v1.svg" }],
    },
    {
      id: "colors",
      title: "Colores",
      items: ["Tinta: #121417", "Azul de acento: #2F6FD8"],
    },
    {
      id: "rules",
      title: "Reglas de uso",
      items: [
        "Escribe el nombre en minúscula: marquekey. Solo el identificador del SDK conserva la mayúscula, Marquekey.load, porque es código.",
        "No cambies los colores de la marca, ni la estires, rotes o le agregues efectos.",
        "No sugieras que marquekey respalda tu producto sin preguntarnos.",
        "Pregunta antes de usar la marca en la página de un producto o en un paquete.",
      ],
    },
  ],
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Kit de imprensa · marquekey",
    description:
      "O logo do marquekey, suas cores e as regras de uso para imprensa, parceiros e vendors que mencionam o marquekey.",
  },
  title: "Kit de marca.",
  lead: "O logo atual e as regras para usá-lo. O logo é temporário e pode mudar antes de ser o definitivo.",
  sections: [
    {
      id: "logo",
      title: "Logo",
      paragraphs: ["Um escudo com uma chave. A marca é tinta com um olho azul."],
      links: [{ label: "Baixar a marca (SVG)", href: "/favicon.v1.svg" }],
    },
    {
      id: "colors",
      title: "Cores",
      items: ["Tinta: #121417", "Azul de destaque: #2F6FD8"],
    },
    {
      id: "rules",
      title: "Regras de uso",
      items: [
        "Escreva o nome em minúscula: marquekey. Só o identificador do SDK mantém a maiúscula, Marquekey.load, porque é código.",
        "Não mude as cores da marca, nem estique, gire ou adicione efeitos.",
        "Não sugira que o marquekey endossa seu produto sem nos perguntar.",
        "Pergunte antes de usar a marca na página de um produto ou em um pacote.",
      ],
    },
  ],
};

export const brandCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

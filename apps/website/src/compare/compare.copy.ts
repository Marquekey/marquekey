import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "Compare marquekey with other tools",
    description:
      "An honest comparison of marquekey with Keygen, Keygate, Cryptolens, LicenseSpring, Polar, Gumroad and Paddle. Every claim has a source and a date.",
  },
  title: "How marquekey compares",
  lead: "We start with what each tool does well. Every claim about another product links to its source and the day we checked it.",
  rule: "Claims about other products are summarized in English from their sources. Rows older than 90 days are re-checked before they stay on the page.",
  open: "Read the comparison",
  entry: {
    seoTitle: "marquekey vs {name}",
    seoDescription:
      "How marquekey compares with {name}: what {name} does well, where the two differ and the source and date of every claim.",
    title: "marquekey and {name}",
    lead: "What {name} does well comes first. Then the differences, each with its source.",
    strengths: "What {name} does well",
    differences: "Where marquekey differs",
    them: "{name}",
    us: "marquekey",
    source: "Source",
    checked: "Checked",
    official: "Official source",
    aggregator: "Third-party source",
    noDifferences: "We have no other claim to make about {name} with a source we have checked.",
    back: "All comparisons",
    tryTitle: "See for yourself.",
    tryBody: "Run marquekey on your machine and issue a first license in minutes.",
    tryAction: "Install marquekey",
  },
} as const;

export type CompareCopy = Widen<typeof en>;

const es: CompareCopy = {
  seo: {
    title: "Compara marquekey con otras herramientas",
    description:
      "Una comparación honesta de marquekey con Keygen, Keygate, Cryptolens, LicenseSpring, Polar, Gumroad y Paddle. Cada afirmación tiene fuente y fecha.",
  },
  title: "Cómo se compara marquekey",
  lead: "Empezamos por lo que cada herramienta hace bien. Cada afirmación sobre otro producto enlaza a su fuente y al día en que la revisamos.",
  rule: "Las afirmaciones sobre otros productos se resumen en inglés a partir de sus fuentes. Las filas de más de 90 días se revisan de nuevo antes de seguir en la página.",
  open: "Leer la comparación",
  entry: {
    seoTitle: "marquekey y {name}",
    seoDescription:
      "Cómo se compara marquekey con {name}: lo que {name} hace bien, en qué difieren y la fuente y la fecha de cada afirmación.",
    title: "marquekey y {name}",
    lead: "Primero lo que {name} hace bien. Después las diferencias, cada una con su fuente.",
    strengths: "Lo que {name} hace bien",
    differences: "En qué se diferencia marquekey",
    them: "{name}",
    us: "marquekey",
    source: "Fuente",
    checked: "Revisado",
    official: "Fuente oficial",
    aggregator: "Fuente de terceros",
    noDifferences: "No tenemos otra afirmación sobre {name} con una fuente que hayamos revisado.",
    back: "Todas las comparaciones",
    tryTitle: "Compruébalo tú mismo.",
    tryBody: "Ejecuta marquekey en tu máquina y emite una primera licencia en minutos.",
    tryAction: "Instalar marquekey",
  },
};

const ptBR: CompareCopy = {
  seo: {
    title: "Compare o marquekey com outras ferramentas",
    description:
      "Uma comparação honesta do marquekey com Keygen, Keygate, Cryptolens, LicenseSpring, Polar, Gumroad e Paddle. Cada afirmação tem fonte e data.",
  },
  title: "Como o marquekey se compara",
  lead: "Começamos pelo que cada ferramenta faz bem. Cada afirmação sobre outro produto leva à sua fonte e ao dia em que a conferimos.",
  rule: "As afirmações sobre outros produtos são resumidas em inglês a partir das fontes. Linhas com mais de 90 dias são conferidas de novo antes de continuar na página.",
  open: "Ler a comparação",
  entry: {
    seoTitle: "marquekey e {name}",
    seoDescription:
      "Como o marquekey se compara com {name}: o que {name} faz bem, onde os dois diferem e a fonte e a data de cada afirmação.",
    title: "marquekey e {name}",
    lead: "Primeiro o que {name} faz bem. Depois as diferenças, cada uma com sua fonte.",
    strengths: "O que o {name} faz bem",
    differences: "Onde o marquekey difere",
    them: "{name}",
    us: "marquekey",
    source: "Fonte",
    checked: "Conferido",
    official: "Fonte oficial",
    aggregator: "Fonte de terceiros",
    noDifferences: "Não temos outra afirmação sobre {name} com uma fonte que tenhamos conferido.",
    back: "Todas as comparações",
    tryTitle: "Confira você mesmo.",
    tryBody: "Rode o marquekey na sua máquina e emita uma primeira licença em minutos.",
    tryAction: "Instalar o marquekey",
  },
};

export const compareCopy: LocalizedCopy<CompareCopy> = { en, es, "pt-BR": ptBR };

export function fill(template: string, name: string): string {
  return template.replaceAll("{name}", name);
}

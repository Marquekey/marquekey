import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "Page not found · marquekey",
    description: "This page does not exist. Go back to the marquekey home page or read the docs.",
  },
  title: "This page does not exist.",
  body: "The link may be old, or the page may not be published yet.",
  home: "Go to the home page",
} as const;

export type NotFoundCopy = Widen<typeof en>;

const es: NotFoundCopy = {
  seo: {
    title: "Página no encontrada · marquekey",
    description: "Esta página no existe. Vuelve al inicio de marquekey o lee la documentación.",
  },
  title: "Esta página no existe.",
  body: "Puede que el enlace sea antiguo o que la página aún no esté publicada.",
  home: "Ir al inicio",
};

const ptBR: NotFoundCopy = {
  seo: {
    title: "Página não encontrada · marquekey",
    description: "Esta página não existe. Volte para a página inicial do marquekey ou leia a documentação.",
  },
  title: "Esta página não existe.",
  body: "O link pode ser antigo ou a página ainda não foi publicada.",
  home: "Ir para a página inicial",
};

export const notFoundCopy: LocalizedCopy<NotFoundCopy> = { en, es, "pt-BR": ptBR };

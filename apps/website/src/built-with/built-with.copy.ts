import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "Built with marquekey",
    description: "Software vendors that sell licensed software with marquekey and asked to be listed.",
  },
  title: "Built with marquekey",
  lead: "Vendors that sell their software with marquekey and asked to be listed here. Nobody appears without their written permission.",
  listTitle: "Listed vendors",
  confirmed: "Confirmed selling live on",
  visit: "Visit",
  newTab: "opens in a new tab",
  emptyTitle: "No vendors are listed yet.",
  emptyBody: "Be the first. If you sell software with marquekey, ask to appear here.",
  askTitle: "Ask to appear",
  askBody:
    "Write to us at the address below or use Contact sales with your name, your website, your permission to list you and a note that you sell in live mode.",
  askAction: "Ask to be listed",
} as const;

export type BuiltWithCopy = Widen<typeof en>;

const es: BuiltWithCopy = {
  seo: {
    title: "Hecho con marquekey",
    description: "Vendors de software que venden con marquekey y pidieron aparecer en la lista.",
  },
  title: "Hecho con marquekey",
  lead: "Vendors que venden su software con marquekey y pidieron aparecer aquí. Nadie figura sin su permiso por escrito.",
  listTitle: "Vendors listados",
  confirmed: "Venta en live confirmada el",
  visit: "Visitar",
  newTab: "se abre en otra pestaña",
  emptyTitle: "Todavía no hay vendors listados.",
  emptyBody: "Sé el primero. Si vendes software con marquekey, pide aparecer aquí.",
  askTitle: "Pide aparecer",
  askBody:
    "Escríbenos a la dirección de abajo o usa Contactar a ventas con tu nombre, tu sitio web, tu permiso para listarte y una nota de que vendes en modo live.",
  askAction: "Pedir aparecer",
};

const ptBR: BuiltWithCopy = {
  seo: {
    title: "Feito com marquekey",
    description: "Vendors de software que vendem com o marquekey e pediram para aparecer na lista.",
  },
  title: "Feito com marquekey",
  lead: "Vendors que vendem seu software com o marquekey e pediram para aparecer aqui. Ninguém aparece sem permissão por escrito.",
  listTitle: "Vendors listados",
  confirmed: "Venda em live confirmada em",
  visit: "Visitar",
  newTab: "abre em outra aba",
  emptyTitle: "Ainda não há vendors listados.",
  emptyBody: "Seja o primeiro. Se você vende software com o marquekey, peça para aparecer aqui.",
  askTitle: "Peça para aparecer",
  askBody:
    "Escreva para nós no endereço abaixo ou use Falar com vendas com seu nome, seu site, sua permissão para listar e um aviso de que você vende em modo live.",
  askAction: "Pedir para aparecer",
};

export const builtWithCopy: LocalizedCopy<BuiltWithCopy> = { en, es, "pt-BR": ptBR };

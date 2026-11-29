import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "Cloud · marquekey",
    description:
      "marquekey Cloud runs the licensing server, store and portal for you, so you install nothing. Start free in test mode and switch to live when you are ready.",
  },
  closed: {
    title: "marquekey Cloud is not open yet.",
    body: "Cloud runs the licensing server, the store and the portal for you, so you install nothing. It opens on the day of the launch.",
    selfHost: "Self-host marquekey in the meantime",
    pricing: "See the plans",
  },
  title: "We run licensing for you.",
  body: "Create an account and start in test mode with an example product. Sign up with email, Google or GitHub, define your features and paste the three lines into your app. You install nothing.",
  signup: "Start free",
  login: "Sign in",
  pricing: "See the plans",
  points: [
    "The same code as the self-hosted server, run for you, with updates and backups.",
    "Each vendor is isolated from the others, and we keep your root keys in custody.",
    "Plans are priced by active licenses. Dev is free while you build: 1 product, 1 seat and 100 live licenses, with test mode unlimited.",
    "Growth and Scale have 99.9% monthly availability with service credits.",
    "You can export your data from your account.",
  ],
} as const;

export type CloudCopy = Widen<typeof en>;

const es: CloudCopy = {
  seo: {
    title: "Cloud administrado · marquekey",
    description:
      "marquekey Cloud opera por ti el servidor de licencias, la tienda y el portal, así que no instalas nada. Empieza gratis en modo test y pasa a live.",
  },
  closed: {
    title: "marquekey Cloud todavía no está abierto.",
    body: "Cloud opera por ti el servidor de licencias, la tienda y el portal, así que no instalas nada. Abre el día del lanzamiento.",
    selfHost: "Mientras tanto, autoaloja marquekey",
    pricing: "Ver los planes",
  },
  title: "Nosotros operamos las licencias por ti.",
  body: "Crea una cuenta y empieza en modo test con un producto de ejemplo. Regístrate con email, Google o GitHub, define tus features y pega las tres líneas en tu app. No instalas nada.",
  signup: "Empezar gratis",
  login: "Iniciar sesión",
  pricing: "Ver los planes",
  points: [
    "El mismo código que el servidor autoalojado, operado por ti, con actualizaciones y backups.",
    "Cada vendor está aislado de los demás, y nosotros custodiamos tus claves raíz.",
    "Los planes se cobran por licencias activas. Dev es gratis mientras construyes: 1 producto, 1 usuario y 100 licencias live, con modo test sin límite.",
    "Growth y Scale tienen disponibilidad mensual del 99,9% con créditos de servicio.",
    "Puedes exportar tus datos desde tu cuenta.",
  ],
};

const ptBR: CloudCopy = {
  seo: {
    title: "Cloud gerenciado · marquekey",
    description:
      "O marquekey Cloud opera para você o servidor de licenças, a loja e o portal, então você não instala nada. Comece grátis em modo test e passe para live.",
  },
  closed: {
    title: "O marquekey Cloud ainda não está aberto.",
    body: "O Cloud opera para você o servidor de licenças, a loja e o portal, então você não instala nada. Abre no dia do lançamento.",
    selfHost: "Enquanto isso, hospede o marquekey",
    pricing: "Ver os planos",
  },
  title: "Nós operamos as licenças para você.",
  body: "Crie uma conta e comece em modo test com um produto de exemplo. Cadastre-se com email, Google ou GitHub, defina suas features e cole as três linhas no seu app. Você não instala nada.",
  signup: "Começar grátis",
  login: "Entrar",
  pricing: "Ver os planos",
  points: [
    "O mesmo código do servidor auto-hospedado, operado para você, com atualizações e backups.",
    "Cada vendor é isolado dos outros, e nós guardamos suas chaves raiz em custódia.",
    "Os planos são cobrados por licenças ativas. O Dev é grátis enquanto você constrói: 1 produto, 1 usuário e 100 licenças live, com modo test sem limite.",
    "Growth e Scale têm disponibilidade mensal de 99,9% com créditos de serviço.",
    "Você pode exportar seus dados da sua conta.",
  ],
};

export const cloudCopy: LocalizedCopy<CloudCopy> = { en, es, "pt-BR": ptBR };

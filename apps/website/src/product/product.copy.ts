import type { LocalizedCopy } from "../infra/i18n.ts";
import type { ProductArea } from "./product.catalog.ts";

export type AreaCopy = { name: string; seoTitle: string; description: string; lead: string; note?: string };

export type ProductCopy = {
  seo: { title: string; description: string };
  title: string;
  lead: string;
  open: string;
  editions: { community: string; enterprise: string; cloud: string };
  included: string;
  docs: string;
  areas: Record<ProductArea, AreaCopy>;
  cta: { title: string; body: string; primary: string; secondary: string };
};

const en: ProductCopy = {
  seo: {
    title: "Product · marquekey",
    description:
      "Everything marquekey does: signed licenses, activations, store and portal, whitelabel, trials, test and live mode, SDKs, usage and resellers.",
  },
  title: "Everything you need to sell self-hosted software.",
  lead: "Each area lists what it does and in which edition it is available. Community is a complete product, and Enterprise and Cloud add what shows up as you grow.",
  open: "See the area",
  editions: { community: "Community", enterprise: "Enterprise", cloud: "Cloud" },
  included: "What is in this area",
  docs: "Read the docs",
  areas: {
    licensing: {
      name: "Licensing",
      seoTitle: "Licensing · marquekey",
      description:
        "Signed licenses that verify offline, activations by key, link or file, limits, grace periods and a chain of trust from your root to each license.",
      lead: "Licenses are signed documents your app verifies on the customer machine. The server activates instances and refreshes the document, and a grace period covers its outages.",
    },
    "store-and-portal": {
      name: "Store and portal",
      seoTitle: "Store and portal · marquekey",
      description:
        "A Client Store with Stripe Checkout and a Client Portal for licenses and invoices, each one a switch you turn on only when you want it.",
      lead: "Sell from a store with your brand, or sell by contract and keep the store off. The portal gives your customers their licenses, activations and invoices.",
    },
    whitelabel: {
      name: "Whitelabel",
      seoTitle: "Whitelabel · marquekey",
      description:
        "Your brand, domain, emails and texts in the store, the portal and the SDK messages. Your customers see your name, not ours.",
      lead: "The store, the portal, the emails, the domain and the messages of the SDK carry your name. The Dev plan of Cloud is the only place that shows a discreet Powered by.",
    },
    trials: {
      name: "Trials",
      seoTitle: "Trials · marquekey",
      description:
        "Let a user start a trial from your product or from the store, with extensions of your own and of sales and protection against abuse.",
      lead: "A trial gives a customer a license for a short time. It starts from your product, from the store or from the dashboard.",
    },
    "test-and-live": {
      name: "Test and live",
      seoTitle: "Test and live mode · marquekey",
      description:
        "Test mode and live mode are separate, as in Stripe: their own roots, keys, customers, webhooks and Stripe account. Nothing in test reaches production.",
      lead: "Build and break things in test mode, then switch to live. Each mode has its own roots and keys, so a test license never verifies against a live key.",
    },
    developers: {
      name: "Developers",
      seoTitle: "For developers · marquekey",
      description:
        "SDKs for TypeScript and Go, a CLI with init, dev and codegen, an MCP server, a REST API with webhooks and an open license format.",
      lead: "Three lines load and verify a license. The CLI writes the snippet for your language and runs a local license server, so you develop with signed licenses and no account.",
    },
    usage: {
      name: "Usage and reports",
      seoTitle: "Usage and reports · marquekey",
      description:
        "Usage reported by heartbeat, observed maximums and alerts, plus reports of issued licenses, estimated revenue and trials.",
      lead: "See how each instance uses what it licensed, alert on limits, and bill by usage when you need it.",
    },
    resellers: {
      name: "Resellers",
      seoTitle: "Resellers · marquekey",
      description:
        "Sell through partners that operate with their own issuer, ceilings and brand, with a signed report of what each one issued.",
      lead: "A reseller gets a certificate for its own issuer with ceilings you set, its own brand and a signed emission report. Cancelling ends the reseller without cutting its customers.",
    },
    "self-hosted-and-cloud": {
      name: "Self-hosted and Cloud",
      seoTitle: "Self-hosted and Cloud · marquekey",
      description:
        "Run marquekey yourself with one command and only Postgres, or let marquekey Cloud run the control plane while your software stays on your servers.",
      lead: "The same code runs both ways. Install it on your Linux server, or use Cloud and skip operating the licensing server.",
    },
  },
  cta: {
    title: "See it work.",
    body: "Install it, or run a local license server in one command.",
    primary: "Install marquekey",
    secondary: "See pricing",
  },
};

const es: ProductCopy = {
  seo: {
    title: "Producto · marquekey",
    description:
      "Todo lo que hace marquekey: licencias firmadas, activaciones, tienda y portal, marca propia, trials, modo test y live, SDKs, uso y revendedores.",
  },
  title: "Todo lo que necesitas para vender software autoalojado.",
  lead: "Cada área lista lo que hace y en qué edición está disponible. Community es un producto completo, y Enterprise y Cloud suman lo que aparece al crecer.",
  open: "Ver el área",
  editions: { community: "Community", enterprise: "Enterprise", cloud: "Cloud" },
  included: "Qué hay en esta área",
  docs: "Leer las docs",
  areas: {
    licensing: {
      name: "Licencias",
      seoTitle: "Licencias · marquekey",
      description:
        "Licencias firmadas que se verifican offline, activaciones por key, link o archivo, límites, períodos de gracia y una cadena de confianza desde tu raíz.",
      lead: "Las licencias son documentos firmados que tu app verifica en la máquina del cliente. El servidor activa instancias y refresca el documento, y un período de gracia cubre sus caídas.",
    },
    "store-and-portal": {
      name: "Tienda y portal",
      seoTitle: "Tienda y portal · marquekey",
      description:
        "Una Client Store con Stripe Checkout y un Client Portal para licencias y facturas, cada uno un interruptor que enciendes solo cuando quieres.",
      lead: "Vende desde una tienda con tu marca, o vende por contrato y deja la tienda apagada. El portal da a tus clientes sus licencias, activaciones y facturas.",
    },
    whitelabel: {
      name: "Marca propia",
      seoTitle: "Marca propia · marquekey",
      description:
        "Tu marca, dominio, emails y textos en la tienda, el portal y los mensajes del SDK. Tus clientes ven tu nombre, no el nuestro.",
      lead: "La tienda, el portal, los emails, el dominio y los mensajes del SDK llevan tu nombre. Solo el plan Dev de Cloud muestra un Powered by discreto.",
    },
    trials: {
      name: "Trials",
      seoTitle: "Trials de licencias · marquekey",
      description:
        "Deja que un usuario empiece un trial desde tu producto o desde la tienda, con extensiones propias y de ventas y protección contra abuso.",
      lead: "Un trial le da a un cliente una licencia por poco tiempo. Empieza desde tu producto, desde la tienda o desde el dashboard.",
    },
    "test-and-live": {
      name: "Test y live",
      seoTitle: "Modo test y live · marquekey",
      description:
        "El modo test y el modo live están separados, como en Stripe: raíces, claves, clientes, webhooks y cuenta de Stripe propios. Nada de test llega a producción.",
      lead: "Construye y rompe cosas en modo test, y pasa a live después. Cada modo tiene sus raíces y claves, así que una licencia de test nunca verifica con una clave live.",
    },
    developers: {
      name: "Desarrolladores",
      seoTitle: "Para desarrolladores · marquekey",
      description:
        "SDKs para TypeScript y Go, un CLI con init, dev y codegen, un servidor MCP, una API REST con webhooks y un formato de licencias abierto.",
      lead: "Tres líneas cargan y verifican una licencia. El CLI escribe el snippet de tu lenguaje y corre un servidor de licencias local, para desarrollar con licencias firmadas y sin cuenta.",
    },
    usage: {
      name: "Uso y reportes",
      seoTitle: "Uso y reportes · marquekey",
      description:
        "Uso reportado por heartbeat, máximos observados y alertas, más reportes de licencias emitidas, ingresos estimados y trials.",
      lead: "Mira cómo usa cada instancia lo que licenció, alerta sobre los límites y cobra por uso cuando lo necesites.",
    },
    resellers: {
      name: "Revendedores",
      seoTitle: "Revendedores · marquekey",
      description:
        "Vende a través de partners que operan con su propio issuer, techos y marca, con un reporte firmado de lo que emitió cada uno.",
      lead: "Un revendedor recibe un certificado para su propio issuer con los techos que tú fijas, su propia marca y un reporte de emisión firmado. Cancelarlo termina al revendedor sin cortar a sus clientes.",
    },
    "self-hosted-and-cloud": {
      name: "Autoalojado y Cloud",
      seoTitle: "Autoalojado y Cloud · marquekey",
      description:
        "Corre marquekey tú mismo con un comando y solo Postgres, o deja que marquekey Cloud opere el plano de control mientras tu software sigue en tus servidores.",
      lead: "El mismo código corre de las dos formas. Instálalo en tu servidor Linux, o usa Cloud y olvídate de operar el servidor de licencias.",
    },
  },
  cta: {
    title: "Míralo funcionar.",
    body: "Instálalo, o corre un servidor de licencias local con un comando.",
    primary: "Instalar marquekey",
    secondary: "Ver precios",
  },
};

const ptBR: ProductCopy = {
  seo: {
    title: "Produto · marquekey",
    description:
      "Tudo o que o marquekey faz: licenças assinadas, ativações, loja e portal, marca própria, trials, modo test e live, SDKs, uso e revendedores.",
  },
  title: "Tudo o que você precisa para vender software auto-hospedado.",
  lead: "Cada área lista o que faz e em que edição está disponível. O Community é um produto completo, e o Enterprise e o Cloud somam o que aparece ao crescer.",
  open: "Ver a área",
  editions: { community: "Community", enterprise: "Enterprise", cloud: "Cloud" },
  included: "O que há nesta área",
  docs: "Ler as docs",
  areas: {
    licensing: {
      name: "Licenças",
      seoTitle: "Licenças · marquekey",
      description:
        "Licenças assinadas que verificam offline, ativações por key, link ou arquivo, limites, períodos de carência e uma cadeia de confiança desde a sua raiz.",
      lead: "As licenças são documentos assinados que seu app verifica na máquina do cliente. O servidor ativa instâncias e atualiza o documento, e um período de carência cobre as quedas dele.",
    },
    "store-and-portal": {
      name: "Loja e portal",
      seoTitle: "Loja e portal · marquekey",
      description:
        "Uma Client Store com Stripe Checkout e um Client Portal para licenças e faturas, cada um um interruptor que você liga só quando quiser.",
      lead: "Venda por uma loja com a sua marca, ou venda por contrato e deixe a loja desligada. O portal dá aos seus clientes suas licenças, ativações e faturas.",
    },
    whitelabel: {
      name: "Marca própria",
      seoTitle: "Marca própria · marquekey",
      description:
        "Sua marca, domínio, emails e textos na loja, no portal e nas mensagens do SDK. Seus clientes veem o seu nome, não o nosso.",
      lead: "A loja, o portal, os emails, o domínio e as mensagens do SDK levam o seu nome. Só o plano Dev do Cloud mostra um Powered by discreto.",
    },
    trials: {
      name: "Trials",
      seoTitle: "Trials de licenças · marquekey",
      description:
        "Deixe um usuário começar um trial pelo seu produto ou pela loja, com extensões próprias e de vendas e proteção contra abuso.",
      lead: "Um trial dá ao cliente uma licença por pouco tempo. Começa pelo seu produto, pela loja ou pelo dashboard.",
    },
    "test-and-live": {
      name: "Test e live",
      seoTitle: "Modo test e live · marquekey",
      description:
        "O modo test e o modo live são separados, como no Stripe: raízes, chaves, clientes, webhooks e conta Stripe próprios. Nada de test chega à produção.",
      lead: "Construa e quebre coisas em modo test, depois passe para live. Cada modo tem suas raízes e chaves, então uma licença de test nunca verifica com uma chave live.",
    },
    developers: {
      name: "Desenvolvedores",
      seoTitle: "Para desenvolvedores · marquekey",
      description:
        "SDKs para TypeScript e Go, um CLI com init, dev e codegen, um servidor MCP, uma API REST com webhooks e um formato de licenças aberto.",
      lead: "Três linhas carregam e verificam uma licença. O CLI escreve o snippet da sua linguagem e roda um servidor de licenças local, para desenvolver com licenças assinadas e sem conta.",
    },
    usage: {
      name: "Uso e relatórios",
      seoTitle: "Uso e relatórios · marquekey",
      description:
        "Uso reportado por heartbeat, máximos observados e alertas, mais relatórios de licenças emitidas, receita estimada e trials.",
      lead: "Veja como cada instância usa o que licenciou, alerte sobre limites e cobre por uso quando precisar.",
    },
    resellers: {
      name: "Revendedores",
      seoTitle: "Venda por revendedores · marquekey",
      description:
        "Venda por meio de parceiros que operam com seu próprio issuer, tetos e marca, com um relatório assinado do que cada um emitiu.",
      lead: "Um revendedor recebe um certificado para o seu próprio issuer com os tetos que você define, sua própria marca e um relatório de emissão assinado. Cancelá-lo encerra o revendedor sem cortar seus clientes.",
    },
    "self-hosted-and-cloud": {
      name: "Auto-hospedado e Cloud",
      seoTitle: "Auto-hospedado e Cloud · marquekey",
      description:
        "Rode o marquekey você mesmo com um comando e só Postgres, ou deixe o marquekey Cloud operar o plano de controle enquanto seu software fica nos seus servidores.",
      lead: "O mesmo código roda dos dois jeitos. Instale no seu servidor Linux, ou use o Cloud e esqueça de operar o servidor de licenças.",
    },
  },
  cta: {
    title: "Veja funcionando.",
    body: "Instale, ou rode um servidor de licenças local com um comando.",
    primary: "Instalar o marquekey",
    secondary: "Ver preços",
  },
};

export const productCopy: LocalizedCopy<ProductCopy> = { en, es, "pt-BR": ptBR };

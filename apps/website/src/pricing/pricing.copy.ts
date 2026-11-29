import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "Pricing · marquekey",
    description:
      "Community is free to self-host with no caps on licenses or activations. Paid editions and marquekey Cloud add what you need as you grow.",
  },
  title: "Free to self-host. Pay when you grow.",
  lead: "Community has no caps on licenses or activations. Paid editions turn on what shows up as you grow, and Cloud runs the control plane for you.",
  tabs: { label: "Plans", selfHosted: "Self-hosted", cloud: "Cloud" },
  free: "Free",
  quote: "Custom quote",
  contactSales: "Contact sales",
  perInstance: "Priced per instance, per month",
  support: {
    community: "Community support",
    "email-72h": "Email support, 72 h",
    "email-24h": "Email support, 24 h",
    direct: "Direct channel",
    contract: "By contract",
  },
  selfHosted: {
    title: "Self-hosted",
    lead: "You run the server on your own infrastructure. Every edition includes everything in Community.",
    plans: {
      community: {
        name: "Community",
        audience: "Every vendor",
        includes: "Everything marked Community in the product catalog, with no caps on licenses or activations.",
        action: "Install marquekey",
      },
      team: { name: "Team", audience: "A vendor that grows", includes: "Community, plus:" },
      business: { name: "Business", audience: "A vendor with a channel", includes: "Team, plus:" },
      custom: {
        name: "Custom",
        audience: "A contract",
        includes: "Business, plus:",
        extra: "An SLA and custom development",
      },
    },
  },
  cloud: {
    title: "Cloud",
    lead: "marquekey runs the licensing server, store and portal for you. Plans are priced by active licenses.",
    tablePlans: "Cloud plans",
    activeLicenses: "Active licenses",
    activeDefinition:
      "A live license with a document issued or an activation seen in the last 90 days. Test mode never counts.",
    columns: {
      plan: "Plan",
      licenses: "Active licenses",
      products: "Products",
      users: "Users",
      domains: "Custom domains",
      poweredBy: "Powered by",
      support: "Support",
      sla: "SLA",
      price: "Price",
    },
    yes: "Yes",
    no: "No",
    unlimited: "Custom",
    plans: { dev: "Dev", starter: "Starter", growth: "Growth", scale: "Scale", enterprise: "Enterprise" },
    notes: [
      "Dev is free while you build: 1 product, 1 seat and 100 live licenses, with test mode unlimited. When you grow past that, a paid plan is the next step. It shows a discreet Powered by marquekey footer in the store, the portal and emails. No paid plan shows it.",
      "Scale includes every enterprise capability that works per vendor, with no limits. Usage-based billing and import and export are in every plan.",
      "Going over the active licenses of your plan gives you 30 days of margin. After that only new live licenses are held back.",
    ],
    start: "Start free",
    sla: "99.9% monthly availability with service credits",
  },
  compare: {
    title: "What each edition turns on",
    caption: "Enterprise capabilities by edition",
    feature: "Capability",
    community: "Community",
    team: "Team",
    business: "Business",
    custom: "Custom",
    cloud: "Cloud",
    included: "Included",
    notIncluded: "Not included",
    allPlans: "Every plan",
    scalePlan: "Scale",
    managed: "Managed by us",
  },
  faq: {
    title: "Questions",
    items: [
      {
        question: "What counts as an active license?",
        answer:
          "In Cloud, a live license that had a document issued or an activation seen in the last 90 days. Licenses in test mode never count. Self-hosted Community has no cap on licenses or activations.",
      },
      {
        question: "What happens when my marquekey license ends?",
        answer:
          "The enterprise capabilities turn off and nothing is deleted. The installs of your customers keep verifying their licenses, because they verify with the public key of your product and not with us.",
      },
      {
        question: "Does marquekey take a cut of my sales?",
        answer:
          "No. Your customers pay through your own Stripe account. marquekey is not a merchant of record and takes no commission on your sales.",
      },
      {
        question: "What about currency and taxes?",
        answer:
          "Quotes are in US dollars. Because marquekey is not a merchant of record, taxes on the licenses you sell are handled through your own Stripe account.",
      },
    ],
  },
  closing: {
    title: "Start free, or talk to us.",
    body: "Install Community in one command, open a Cloud account in test mode, or tell us what you sell and we will point you to an edition.",
    primary: "Install marquekey",
    secondary: "Contact sales",
  },
} as const;

export type PricingCopy = Widen<typeof en>;

const es: PricingCopy = {
  seo: {
    title: "Precios · marquekey",
    description:
      "Community es gratis para autoalojar y sin límites de licencias ni activaciones. Las ediciones de pago y marquekey Cloud suman lo que necesitas al crecer.",
  },
  title: "Gratis para autoalojar. Paga cuando crezcas.",
  lead: "Community no tiene límites de licencias ni de activaciones. Las ediciones de pago encienden lo que aparece al crecer, y Cloud opera el plano de control por ti.",
  tabs: { label: "Planes", selfHosted: "Autoalojado", cloud: "Cloud" },
  free: "Gratis",
  quote: "Cotización a medida",
  contactSales: "Contactar a ventas",
  perInstance: "Se cotiza por instancia, por mes",
  support: {
    community: "Soporte de la comunidad",
    "email-72h": "Soporte por email, 72 h",
    "email-24h": "Soporte por email, 24 h",
    direct: "Canal directo",
    contract: "Por contrato",
  },
  selfHosted: {
    title: "Autoalojado",
    lead: "Tú operas el servidor en tu propia infraestructura. Cada edición incluye todo Community.",
    plans: {
      community: {
        name: "Community",
        audience: "Todo vendor",
        includes: "Todo lo marcado Community en el catálogo del producto, sin límites de licencias ni de activaciones.",
        action: "Instalar marquekey",
      },
      team: { name: "Team", audience: "Un vendor que crece", includes: "Community, más:" },
      business: { name: "Business", audience: "Un vendor con canal", includes: "Team, más:" },
      custom: {
        name: "A medida",
        audience: "Un contrato",
        includes: "Business, más:",
        extra: "Un SLA y desarrollo a pedido",
      },
    },
  },
  cloud: {
    title: "Cloud",
    lead: "marquekey opera por ti el servidor de licencias, la tienda y el portal. Los planes se cobran por licencias activas.",
    tablePlans: "Planes de Cloud",
    activeLicenses: "Licencias activas",
    activeDefinition:
      "Una licencia live con un documento emitido o una activación vista en los últimos 90 días. El modo test nunca cuenta.",
    columns: {
      plan: "Plan",
      licenses: "Licencias activas",
      products: "Productos",
      users: "Usuarios",
      domains: "Dominios propios",
      poweredBy: "Powered by",
      support: "Soporte",
      sla: "SLA",
      price: "Precio",
    },
    yes: "Sí",
    no: "No",
    unlimited: "A medida",
    plans: { dev: "Dev", starter: "Starter", growth: "Growth", scale: "Scale", enterprise: "Enterprise" },
    notes: [
      "Dev es gratis mientras construyes: 1 producto, 1 usuario y 100 licencias live, con modo test sin límite. Cuando creces más allá, el siguiente paso es un plan de pago. Muestra un pie discreto de Powered by marquekey en la tienda, el portal y los emails. Ningún plan de pago lo muestra.",
      "Scale incluye todas las capabilities enterprise que funcionan por vendor, sin límites. La facturación por uso y el import y export están en todos los planes.",
      "Pasarte de las licencias activas de tu plan te da 30 días de margen. Después solo se frenan las licencias live nuevas.",
    ],
    start: "Empezar gratis",
    sla: "Disponibilidad mensual del 99,9% con créditos de servicio",
  },
  compare: {
    title: "Qué enciende cada edición",
    caption: "Capabilities enterprise por edición",
    feature: "Capability",
    community: "Community",
    team: "Team",
    business: "Business",
    custom: "A medida",
    cloud: "Cloud",
    included: "Incluida",
    notIncluded: "No incluida",
    allPlans: "Todos los planes",
    scalePlan: "Scale",
    managed: "La operamos nosotros",
  },
  faq: {
    title: "Preguntas",
    items: [
      {
        question: "¿Qué cuenta como licencia activa?",
        answer:
          "En Cloud, una licencia live con un documento emitido o una activación vista en los últimos 90 días. Las licencias en modo test nunca cuentan. Community autoalojado no tiene límite de licencias ni de activaciones.",
      },
      {
        question: "¿Qué pasa cuando vence mi licencia de marquekey?",
        answer:
          "Las capabilities enterprise se apagan y no se borra nada. Las instalaciones de tus clientes siguen verificando sus licencias, porque verifican con la clave pública de tu producto y no con nosotros.",
      },
      {
        question: "¿marquekey se queda con una parte de mis ventas?",
        answer:
          "No. Tus clientes pagan a través de tu propia cuenta de Stripe. marquekey no es merchant of record y no cobra comisión sobre tus ventas.",
      },
      {
        question: "¿Y la moneda y los impuestos?",
        answer:
          "Las cotizaciones son en dólares estadounidenses. Como marquekey no es merchant of record, los impuestos de las licencias que vendes se resuelven con tu propia cuenta de Stripe.",
      },
    ],
  },
  closing: {
    title: "Empieza gratis, o habla con nosotros.",
    body: "Instala Community con un comando, abre una cuenta de Cloud en modo test, o cuéntanos qué vendes y te indicamos una edición.",
    primary: "Instalar marquekey",
    secondary: "Contactar a ventas",
  },
};

const ptBR: PricingCopy = {
  seo: {
    title: "Preços · marquekey",
    description:
      "O Community é gratuito para hospedar sozinho e sem limites de licenças nem ativações. As edições pagas e o marquekey Cloud somam o que você precisa ao crescer.",
  },
  title: "Grátis para hospedar. Pague quando crescer.",
  lead: "O Community não tem limites de licenças nem de ativações. As edições pagas ligam o que aparece ao crescer, e o Cloud opera o plano de controle para você.",
  tabs: { label: "Planos", selfHosted: "Auto-hospedado", cloud: "Cloud" },
  free: "Grátis",
  quote: "Cotação sob medida",
  contactSales: "Falar com vendas",
  perInstance: "Cotado por instância, por mês",
  support: {
    community: "Suporte da comunidade",
    "email-72h": "Suporte por email, 72 h",
    "email-24h": "Suporte por email, 24 h",
    direct: "Canal direto",
    contract: "Por contrato",
  },
  selfHosted: {
    title: "Auto-hospedado",
    lead: "Você opera o servidor na sua própria infraestrutura. Cada edição inclui tudo do Community.",
    plans: {
      community: {
        name: "Community",
        audience: "Todo vendor",
        includes: "Tudo o que está marcado Community no catálogo do produto, sem limites de licenças nem de ativações.",
        action: "Instalar o marquekey",
      },
      team: { name: "Team", audience: "Um vendor que cresce", includes: "Community, mais:" },
      business: { name: "Business", audience: "Um vendor com canal", includes: "Team, mais:" },
      custom: {
        name: "Sob medida",
        audience: "Um contrato",
        includes: "Business, mais:",
        extra: "Um SLA e desenvolvimento sob demanda",
      },
    },
  },
  cloud: {
    title: "Cloud",
    lead: "O marquekey opera para você o servidor de licenças, a loja e o portal. Os planos são cobrados por licenças ativas.",
    tablePlans: "Planos do Cloud",
    activeLicenses: "Licenças ativas",
    activeDefinition:
      "Uma licença live com um documento emitido ou uma ativação vista nos últimos 90 dias. O modo test nunca conta.",
    columns: {
      plan: "Plano",
      licenses: "Licenças ativas",
      products: "Produtos",
      users: "Usuários",
      domains: "Domínios próprios",
      poweredBy: "Powered by",
      support: "Suporte",
      sla: "SLA",
      price: "Preço",
    },
    yes: "Sim",
    no: "Não",
    unlimited: "Sob medida",
    plans: { dev: "Dev", starter: "Starter", growth: "Growth", scale: "Scale", enterprise: "Enterprise" },
    notes: [
      "O Dev é grátis enquanto você constrói: 1 produto, 1 usuário e 100 licenças live, com modo test sem limite. Quando você crescer além disso, o próximo passo é um plano pago. Mostra um rodapé discreto de Powered by marquekey na loja, no portal e nos emails. Nenhum plano pago o mostra.",
      "O Scale inclui todas as capabilities enterprise que funcionam por vendor, sem limites. A cobrança por uso e o import e export estão em todos os planos.",
      "Passar das licenças ativas do seu plano dá 30 dias de margem. Depois disso só as novas licenças live são seguradas.",
    ],
    start: "Começar grátis",
    sla: "Disponibilidade mensal de 99,9% com créditos de serviço",
  },
  compare: {
    title: "O que cada edição liga",
    caption: "Capabilities enterprise por edição",
    feature: "Capability",
    community: "Community",
    team: "Team",
    business: "Business",
    custom: "Sob medida",
    cloud: "Cloud",
    included: "Incluída",
    notIncluded: "Não incluída",
    allPlans: "Todos os planos",
    scalePlan: "Scale",
    managed: "Operada por nós",
  },
  faq: {
    title: "Perguntas",
    items: [
      {
        question: "O que conta como licença ativa?",
        answer:
          "No Cloud, uma licença live com um documento emitido ou uma ativação vista nos últimos 90 dias. Licenças em modo test nunca contam. O Community auto-hospedado não tem limite de licenças nem de ativações.",
      },
      {
        question: "O que acontece quando a minha licença do marquekey vence?",
        answer:
          "As capabilities enterprise se desligam e nada é apagado. As instalações dos seus clientes continuam verificando suas licenças, porque verificam com a chave pública do seu produto e não conosco.",
      },
      {
        question: "O marquekey fica com uma parte das minhas vendas?",
        answer:
          "Não. Seus clientes pagam pela sua própria conta Stripe. O marquekey não é merchant of record e não cobra comissão sobre as suas vendas.",
      },
      {
        question: "E a moeda e os impostos?",
        answer:
          "As cotações são em dólares americanos. Como o marquekey não é merchant of record, os impostos das licenças que você vende são tratados pela sua própria conta Stripe.",
      },
    ],
  },
  closing: {
    title: "Comece grátis, ou fale com a gente.",
    body: "Instale o Community com um comando, abra uma conta Cloud em modo test, ou conte o que você vende e indicamos uma edição.",
    primary: "Instalar o marquekey",
    secondary: "Falar com vendas",
  },
};

export const pricingCopy: LocalizedCopy<PricingCopy> = { en, es, "pt-BR": ptBR };

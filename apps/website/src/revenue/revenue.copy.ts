import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  title: "Start charging for free. Earn more as you grow.",
  lead: "Community has everything you need to sell your first license. Enterprise adds the models that close bigger deals: usage, partners, concurrent seats, more payment providers, several brands and air-gapped customers.",
  modelsLabel: "Ways to charge",
  ledgerLabel: "Payouts, example",
  totalLabel: "This week",
  footnote: "Example amounts. Payments go straight to your own accounts. marquekey takes no cut of your sales.",
  groups: [
    {
      id: "community",
      title: "Start charging",
      badge: "Community",
      note: "Free and self-hosted, with no caps on licenses or activations.",
    },
    {
      id: "enterprise",
      title: "Grow revenue",
      badge: "Enterprise",
      note: "Also in Enterprise: advanced revenue reports with cohorts and churn, SSO and SCIM for your team, your root in a KMS or HSM, and high availability.",
    },
  ],
  enterpriseCta: "Talk to sales about Enterprise",
  enterpriseTag: "Unlocks with Enterprise",
  marquee: [
    [
      "+ $4,790.00  Northwind Labs  Business yearly",
      "+ $612.40  usage overage",
      "+ $2,150.00  royalties  Iberia Partners",
      "+ $9,600.00  50 floating seats",
      "+ $42,000.00  air-gapped contract",
    ],
    [
      "trial converted  Pine & Co",
      "+ $1,200.00  perpetual",
      "+ $3,480.00  royalties  Nordic MSP",
      "+ $890.00  Paddle",
      "+ $1,450.00  second brand",
    ],
  ],
  models: [
    {
      id: "subscriptions",
      group: "community",
      title: "Subscriptions",
      body: "Monthly or yearly plans. The Client Store runs checkout and renewals, and each renewal refreshes the signed document. A missed payment falls into grace before anything locks.",
      ledger: [
        { who: "Northwind Labs", what: "Business, yearly", amount: 4790 },
        { who: "Kestrel Systems", what: "Team, monthly renewal", amount: 49 },
        { who: "Halden AB", what: "Business, monthly renewal", amount: 499 },
      ],
    },
    {
      id: "perpetual",
      group: "community",
      title: "Perpetual licenses",
      body: "Charge once and the license never ends. Sell the next major version or a support plan later, from the same store.",
      ledger: [
        { who: "Halden AB", what: "Perpetual license", amount: 1200 },
        { who: "Ostrava Labs", what: "Perpetual license", amount: 1200 },
        { who: "Tidewater Inc", what: "Perpetual, 3 instances", amount: 3600 },
      ],
    },
    {
      id: "seats",
      group: "community",
      title: "Seats and add-ons",
      body: "The store calculator prices by quantity, and extras sit on top of a plan. Customers add seats or a support tier from the portal, and the next document carries the change.",
      ledger: [
        { who: "Orbit Freight", what: "+10 seats", amount: 490 },
        { who: "Kestrel Systems", what: "Priority support", amount: 99 },
        { who: "Pine & Co", what: "+5 seats", amount: 245 },
      ],
    },
    {
      id: "trials",
      group: "community",
      title: "Trials and quotes",
      body: "Start a trial from the store or from inside your app, and close sales-led deals with a payment link for the exact quote.",
      ledger: [
        { who: "Pine & Co", what: "Trial converted to Team, yearly", amount: 490 },
        { who: "Lumen Health", what: "Quote paid by link", amount: 18000 },
        { who: "Ostrava Labs", what: "Trial converted to Business", amount: 499 },
      ],
    },
    {
      id: "usage",
      group: "enterprise",
      title: "Usage-based billing",
      body: "Charge for what customers actually use: inference calls, agents, shipments. Apps report usage with each heartbeat, even after days offline, and marquekey bills what goes over the license.",
      ledger: [
        { who: "Northwind Labs", what: "Inference calls over limit", amount: 612.4 },
        { who: "Orbit Freight", what: "Tracked shipments over limit", amount: 188 },
        { who: "Kestrel Systems", what: "Agents over limit", amount: 95 },
      ],
    },
    {
      id: "resellers",
      group: "enterprise",
      title: "Resellers and partners",
      body: "Open new regions without hiring. Partners and MSPs sell under their own issuer and brand, inside the limits you set, and signed emission reports tell you exactly what they owe.",
      ledger: [
        { who: "Iberia Partners", what: "Royalties, Q3 report", amount: 2150 },
        { who: "Nordic MSP", what: "Royalties, Q3 report", amount: 3480 },
        { who: "Pacific Channel", what: "Royalties, Q3 report", amount: 1275 },
      ],
    },
    {
      id: "floating",
      group: "enterprise",
      title: "Floating licenses",
      body: "Sell concurrent use instead of named seats: a pool of N instances at a time, with borrowing for laptops that go offline. Larger teams pay for the pool.",
      ledger: [
        { who: "Arcadia Bank", what: "Floating pool, 50 concurrent", amount: 9600 },
        { who: "Tidewater Inc", what: "Floating pool, 20 concurrent", amount: 4200 },
        { who: "Halden AB", what: "Pool raised to 30", amount: 1800 },
      ],
    },
    {
      id: "providers",
      group: "enterprise",
      title: "More payment providers",
      body: "Add Paddle, Lemon Squeezy or Polar next to Stripe, so customers who need a merchant of record, or pay from another region, can still buy from your store.",
      ledger: [
        { who: "Ostrava Labs", what: "Business, yearly, via Paddle", amount: 890 },
        { who: "Pine & Co", what: "Team, monthly, via Polar", amount: 49 },
        { who: "Kestrel Systems", what: "Add-on, via Lemon Squeezy", amount: 99 },
      ],
    },
    {
      id: "brands",
      group: "enterprise",
      title: "Several brands",
      body: "Sell the same product as several brands or for several markets, each with its own store, portal, emails and domain, from one dashboard.",
      ledger: [
        { who: "Acme Deploy EU", what: "Business, yearly", amount: 4790 },
        { who: "Acme Edge", what: "Team, yearly", amount: 1450 },
        { who: "Acme Deploy LATAM", what: "Business, monthly", amount: 399 },
      ],
    },
    {
      id: "airgapped",
      group: "enterprise",
      title: "Air-gapped at scale",
      body: "Win banks, governments and factories. Batch offline activations, long-lived documents and an offline relay let customers with no internet buy and renew hundreds of installs.",
      ledger: [
        { who: "Arcadia Bank", what: "400 offline installs, yearly", amount: 42000 },
        { who: "Ministry of Ports", what: "Renewal by file", amount: 28500 },
        { who: "Delta Plant 7", what: "60 offline installs", amount: 6300 },
      ],
    },
  ],
} as const;

export type RevenueCopy = Widen<typeof en>;

type Row = { who: string; what: string; amount: number };
type Ledger = readonly [Row, Row, Row];

const rows = (index: number, whats: readonly [string, string, string]): Ledger => {
  const source = en.models[index]?.ledger ?? [];
  const row = (position: number): Row => ({
    who: source[position]?.who ?? "",
    what: whats[position] ?? "",
    amount: source[position]?.amount ?? 0,
  });
  return [row(0), row(1), row(2)];
};

const es: RevenueCopy = {
  title: "Empieza a cobrar gratis. Gana más a medida que creces.",
  lead: "Community trae todo lo necesario para vender tu primera licencia. Enterprise suma los modelos que cierran negocios más grandes: uso, socios, asientos concurrentes, más proveedores de pago, varias marcas y clientes aislados de internet.",
  modelsLabel: "Formas de cobrar",
  ledgerLabel: "Pagos, ejemplo",
  totalLabel: "Esta semana",
  footnote:
    "Montos de ejemplo. Los pagos van directo a tus propias cuentas. marquekey no se queda con una parte de tus ventas.",
  groups: [
    {
      id: "community",
      title: "Empieza a cobrar",
      badge: "Community",
      note: "Gratis y autoalojado, sin límites de licencias ni de activaciones.",
    },
    {
      id: "enterprise",
      title: "Haz crecer tus ingresos",
      badge: "Enterprise",
      note: "También en Enterprise: reportes de ingresos avanzados con cohortes y cancelaciones, SSO y SCIM para tu equipo, tu raíz en un KMS o HSM y alta disponibilidad.",
    },
  ],
  enterpriseCta: "Habla con ventas sobre Enterprise",
  enterpriseTag: "Se desbloquea con Enterprise",
  marquee: [
    [
      "+ $4,790.00  Northwind Labs  Business anual",
      "+ $612.40  exceso de uso",
      "+ $2,150.00  regalías  Iberia Partners",
      "+ $9,600.00  50 asientos flotantes",
      "+ $42,000.00  contrato aislado de internet",
    ],
    [
      "prueba convertida  Pine & Co",
      "+ $1,200.00  perpetua",
      "+ $3,480.00  regalías  Nordic MSP",
      "+ $890.00  Paddle",
      "+ $1,450.00  segunda marca",
    ],
  ],
  models: [
    {
      id: "subscriptions",
      group: "community",
      title: "Suscripciones",
      body: "Planes mensuales o anuales. El Client Store gestiona el pago y las renovaciones, y cada renovación actualiza el documento firmado. Un pago fallido pasa a periodo de gracia antes de que algo se bloquee.",
      ledger: rows(0, ["Business, anual", "Team, renovación mensual", "Business, renovación mensual"]),
    },
    {
      id: "perpetual",
      group: "community",
      title: "Licencias perpetuas",
      body: "Cobra una vez y la licencia nunca termina. Vende después la siguiente versión mayor o un plan de soporte, desde la misma tienda.",
      ledger: rows(1, ["Licencia perpetua", "Licencia perpetua", "Perpetua, 3 instancias"]),
    },
    {
      id: "seats",
      group: "community",
      title: "Asientos y complementos",
      body: "La calculadora de la tienda cobra por cantidad y los extras se suman a un plan. Los clientes agregan asientos o un nivel de soporte desde el portal, y el siguiente documento incluye el cambio.",
      ledger: rows(2, ["+10 asientos", "Soporte prioritario", "+5 asientos"]),
    },
    {
      id: "trials",
      group: "community",
      title: "Pruebas y cotizaciones",
      body: "Inicia una prueba desde la tienda o desde dentro de tu app, y cierra ventas lideradas por ventas con un enlace de pago para la cotización exacta.",
      ledger: rows(3, [
        "Prueba convertida a Team, anual",
        "Cotización pagada por enlace",
        "Prueba convertida a Business",
      ]),
    },
    {
      id: "usage",
      group: "enterprise",
      title: "Facturación por uso",
      body: "Cobra lo que tus clientes realmente usan: llamadas de inferencia, agentes, envíos. Las apps reportan el uso con cada latido, incluso tras días sin conexión, y marquekey factura lo que excede la licencia.",
      ledger: rows(4, [
        "Llamadas de inferencia sobre el límite",
        "Envíos rastreados sobre el límite",
        "Agentes sobre el límite",
      ]),
    },
    {
      id: "resellers",
      group: "enterprise",
      title: "Revendedores y socios",
      body: "Abre nuevas regiones sin contratar. Socios y MSP venden bajo su propio emisor y marca, dentro de los límites que tú defines, y los reportes de emisión firmados te dicen exactamente cuánto te deben.",
      ledger: rows(5, ["Regalías, reporte T3", "Regalías, reporte T3", "Regalías, reporte T3"]),
    },
    {
      id: "floating",
      group: "enterprise",
      title: "Licencias flotantes",
      body: "Vende uso concurrente en lugar de asientos nominales: un pool de N instancias a la vez, con préstamo para laptops que se quedan sin conexión. Los equipos más grandes pagan por el pool.",
      ledger: rows(6, ["Pool flotante, 50 concurrentes", "Pool flotante, 20 concurrentes", "Pool ampliado a 30"]),
    },
    {
      id: "providers",
      group: "enterprise",
      title: "Más proveedores de pago",
      body: "Suma Paddle, Lemon Squeezy o Polar junto a Stripe, para que los clientes que necesitan un merchant of record, o que pagan desde otra región, puedan comprar en tu tienda.",
      ledger: rows(7, ["Business, anual, vía Paddle", "Team, mensual, vía Polar", "Complemento, vía Lemon Squeezy"]),
    },
    {
      id: "brands",
      group: "enterprise",
      title: "Varias marcas",
      body: "Vende el mismo producto como varias marcas o para varios mercados, cada una con su propia tienda, portal, correos y dominio, desde un solo panel.",
      ledger: rows(8, ["Business, anual", "Team, anual", "Business, mensual"]),
    },
    {
      id: "airgapped",
      group: "enterprise",
      title: "Entornos aislados a escala",
      body: "Gana bancos, gobiernos y fábricas. Activaciones offline por lotes, documentos de larga duración y un relay offline permiten que clientes sin internet compren y renueven cientos de instalaciones.",
      ledger: rows(9, ["400 instalaciones offline, anual", "Renovación por archivo", "60 instalaciones offline"]),
    },
  ],
};

const ptBR: RevenueCopy = {
  title: "Comece a cobrar de graça. Ganhe mais conforme você cresce.",
  lead: "O Community traz tudo o que você precisa para vender sua primeira licença. O Enterprise adiciona os modelos que fecham negócios maiores: uso, parceiros, assentos simultâneos, mais provedores de pagamento, várias marcas e clientes sem acesso à internet.",
  modelsLabel: "Formas de cobrar",
  ledgerLabel: "Repasses, exemplo",
  totalLabel: "Esta semana",
  footnote:
    "Valores de exemplo. Os pagamentos vão direto para as suas contas. O marquekey não fica com nenhuma parte das suas vendas.",
  groups: [
    {
      id: "community",
      title: "Comece a cobrar",
      badge: "Community",
      note: "Gratuito e auto-hospedado, sem limite de licenças nem de ativações.",
    },
    {
      id: "enterprise",
      title: "Faça a receita crescer",
      badge: "Enterprise",
      note: "Também no Enterprise: relatórios de receita avançados com coortes e churn, SSO e SCIM para o seu time, sua raiz em um KMS ou HSM e alta disponibilidade.",
    },
  ],
  enterpriseCta: "Fale com vendas sobre o Enterprise",
  enterpriseTag: "Liberado com o Enterprise",
  marquee: [
    [
      "+ US$ 4.790,00  Northwind Labs  Business anual",
      "+ US$ 612,40  excedente de uso",
      "+ US$ 2.150,00  royalties  Iberia Partners",
      "+ US$ 9.600,00  50 assentos flutuantes",
      "+ US$ 42.000,00  contrato isolado da internet",
    ],
    [
      "teste convertido  Pine & Co",
      "+ US$ 1.200,00  perpétua",
      "+ US$ 3.480,00  royalties  Nordic MSP",
      "+ US$ 890,00  Paddle",
      "+ US$ 1.450,00  segunda marca",
    ],
  ],
  models: [
    {
      id: "subscriptions",
      group: "community",
      title: "Assinaturas",
      body: "Planos mensais ou anuais. O Client Store cuida do checkout e das renovações, e cada renovação atualiza o documento assinado. Um pagamento atrasado entra em período de carência antes de qualquer bloqueio.",
      ledger: rows(0, ["Business, anual", "Team, renovação mensal", "Business, renovação mensal"]),
    },
    {
      id: "perpetual",
      group: "community",
      title: "Licenças perpétuas",
      body: "Cobre uma vez e a licença nunca expira. Venda depois a próxima versão principal ou um plano de suporte, na mesma loja.",
      ledger: rows(1, ["Licença perpétua", "Licença perpétua", "Perpétua, 3 instâncias"]),
    },
    {
      id: "seats",
      group: "community",
      title: "Assentos e complementos",
      body: "A calculadora da loja cobra por quantidade, e os extras entram sobre um plano. Os clientes adicionam assentos ou um nível de suporte pelo portal, e o próximo documento já traz a mudança.",
      ledger: rows(2, ["+10 assentos", "Suporte prioritário", "+5 assentos"]),
    },
    {
      id: "trials",
      group: "community",
      title: "Testes e orçamentos",
      body: "Inicie um teste pela loja ou de dentro do seu app e feche vendas consultivas com um link de pagamento para o orçamento exato.",
      ledger: rows(3, [
        "Teste convertido para Team, anual",
        "Orçamento pago por link",
        "Teste convertido para Business",
      ]),
    },
    {
      id: "usage",
      group: "enterprise",
      title: "Cobrança por uso",
      body: "Cobre pelo que os clientes realmente usam: chamadas de inferência, agentes, remessas. Os apps reportam o uso a cada heartbeat, mesmo depois de dias offline, e o marquekey cobra o que passa do limite da licença.",
      ledger: rows(4, [
        "Chamadas de inferência acima do limite",
        "Remessas rastreadas acima do limite",
        "Agentes acima do limite",
      ]),
    },
    {
      id: "resellers",
      group: "enterprise",
      title: "Revendedores e parceiros",
      body: "Abra novas regiões sem contratar. Parceiros e MSPs vendem com emissor e marca próprios, dentro dos limites que você define, e os relatórios de emissão assinados mostram exatamente quanto eles devem.",
      ledger: rows(5, [
        "Royalties, relatório do 3º tri",
        "Royalties, relatório do 3º tri",
        "Royalties, relatório do 3º tri",
      ]),
    },
    {
      id: "floating",
      group: "enterprise",
      title: "Licenças flutuantes",
      body: "Venda uso simultâneo em vez de assentos nomeados: um pool de N instâncias por vez, com empréstimo para notebooks que ficam offline. Times maiores pagam pelo pool.",
      ledger: rows(6, ["Pool flutuante, 50 simultâneos", "Pool flutuante, 20 simultâneos", "Pool ampliado para 30"]),
    },
    {
      id: "providers",
      group: "enterprise",
      title: "Mais provedores de pagamento",
      body: "Adicione Paddle, Lemon Squeezy ou Polar ao lado do Stripe, para que clientes que precisam de um merchant of record, ou que pagam de outra região, também consigam comprar na sua loja.",
      ledger: rows(7, ["Business, anual, via Paddle", "Team, mensal, via Polar", "Complemento, via Lemon Squeezy"]),
    },
    {
      id: "brands",
      group: "enterprise",
      title: "Várias marcas",
      body: "Venda o mesmo produto como várias marcas ou para vários mercados, cada uma com sua loja, portal, e-mails e domínio, tudo em um único painel.",
      ledger: rows(8, ["Business, anual", "Team, anual", "Business, mensal"]),
    },
    {
      id: "airgapped",
      group: "enterprise",
      title: "Ambientes isolados em escala",
      body: "Conquiste bancos, governos e fábricas. Ativações offline em lote, documentos de longa duração e um relay offline permitem que clientes sem internet comprem e renovem centenas de instalações.",
      ledger: rows(9, ["400 instalações offline, anual", "Renovação por arquivo", "60 instalações offline"]),
    },
  ],
};

export const revenueCopy: LocalizedCopy<RevenueCopy> = { en, es, "pt-BR": ptBR };

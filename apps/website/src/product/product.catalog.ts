import type { LocaleCode } from "../infra/i18n.ts";

export const editions = ["community", "enterprise", "cloud"] as const;
export type Edition = (typeof editions)[number];

export const productAreas = [
  "licensing",
  "store-and-portal",
  "whitelabel",
  "trials",
  "test-and-live",
  "developers",
  "usage",
  "resellers",
  "self-hosted-and-cloud",
] as const;
export type ProductArea = (typeof productAreas)[number];

export type CatalogEntry = {
  id: string;
  area: ProductArea;
  edition: Edition;
  spec: string;
  capability?: string;
  label: Record<LocaleCode, string>;
};

function entry(
  id: string,
  area: ProductArea,
  edition: Edition,
  spec: string,
  label: readonly [string, string, string],
  capability?: string,
): CatalogEntry {
  const [en, es, ptBR] = label;
  return { id, area, edition, spec, ...(capability ? { capability } : {}), label: { en, es, "pt-BR": ptBR } };
}

export const productCatalog: readonly CatalogEntry[] = [
  entry("licenses.lifecycle", "licensing", "community", "01", [
    "Issue, suspend, resume, revoke and rotate the key of a license",
    "Emite, suspende, reanuda, revoca y rota la key de una licencia",
    "Emita, suspenda, retome, revogue e rotacione a key de uma licença",
  ]),
  entry("licenses.terms", "licensing", "community", "01", [
    "Perpetual and subscription licenses, with contracts and grace",
    "Licencias perpetuas y por suscripción, con contratos y gracia",
    "Licenças perpétuas e por assinatura, com contratos e carência",
  ]),
  entry("licenses.limits", "licensing", "community", "01", [
    "Global and per-feature limits",
    "Límites globales y por feature",
    "Limites globais e por feature",
  ]),
  entry("activations.core", "licensing", "community", "01", [
    "Activation by key or link, refresh, heartbeat and deactivation, with an identity per instance",
    "Activación por key o por link, refresh, heartbeat y desactivación, con una identidad por instancia",
    "Ativação por key ou link, refresh, heartbeat e desativação, com uma identidade por instância",
  ]),
  entry("activations.offline", "licensing", "community", "01", [
    "Activation and renewal without a network by file or pasted text",
    "Activación y renovación sin red por archivo o texto pegado",
    "Ativação e renovação sem rede por arquivo ou texto colado",
  ]),
  entry("trust.simple", "licensing", "community", "01", [
    "Simple mode with a root backup file and issuer rotation",
    "Modo simple con archivo de respaldo de la raíz y rotación del issuer",
    "Modo simples com arquivo de backup da raiz e rotação do issuer",
  ]),
  entry("trust.revocation", "licensing", "community", "01", [
    "Issuer revocation",
    "Revocación de issuers",
    "Revogação de issuers",
  ]),
  entry("trust.chain", "licensing", "community", "01", [
    "Chain mode with a root app",
    "Modo cadena con app de la raíz",
    "Modo cadeia com app da raiz",
  ]),
  entry(
    "licenses.floating",
    "licensing",
    "enterprise",
    "07",
    [
      "Floating licenses: N simultaneous instances, with borrowing",
      "Licencias flotantes: N instancias simultáneas, con préstamo",
      "Licenças flutuantes: N instâncias simultâneas, com empréstimo",
    ],
    "licenses.floating",
  ),
  entry(
    "activations.airgapped",
    "licensing",
    "enterprise",
    "07",
    [
      "Air-gapped at scale: batch requests, long-lived documents and an offline relay",
      "Entornos aislados a escala: pedidos en lote, documentos de larga vida y relay offline",
      "Ambientes isolados em escala: pedidos em lote, documentos de longa vida e relay offline",
    ],
    "activations.airgapped",
  ),
  entry(
    "trust.rotation",
    "licensing",
    "enterprise",
    "07",
    [
      "Several active roots and rotation without downtime",
      "Varias raíces activas y rotación sin cortes",
      "Várias raízes ativas e rotação sem interrupção",
    ],
    "trust.rotation",
  ),
  entry(
    "trust.kms",
    "licensing",
    "enterprise",
    "07",
    ["Root custody in KMS or HSM", "Custodia de la raíz en KMS o HSM", "Custódia da raiz em KMS ou HSM"],
    "trust.kms",
  ),
  entry("store.client", "store-and-portal", "community", "03", [
    "Client Store: plans, periods, add-ons, Stripe Checkout, renewal and grace",
    "Client Store: planes, períodos, add-ons, Stripe Checkout, renovación y gracia",
    "Client Store: planos, períodos, add-ons, Stripe Checkout, renovação e carência",
  ]),
  entry("portal.client", "store-and-portal", "community", "03", [
    "Client Portal: licenses, keys, activations, seats, invoices and renewal",
    "Client Portal: licencias, keys, activaciones, seats, facturas y renovación",
    "Client Portal: licenças, keys, ativações, seats, faturas e renovação",
  ]),
  entry("store.modes", "store-and-portal", "community", "03", [
    "Sales-led, self-service and hybrid modes with a switch for each piece",
    "Modos sales-led, self-service e híbrido con un interruptor por cada pieza",
    "Modos sales-led, self-service e híbrido com um interruptor para cada peça",
  ]),
  entry("store.payment-links", "store-and-portal", "community", "03", [
    "Payment links for quotes and a Contact sales flow",
    "Links de pago para cotizaciones y un flujo de Contact sales",
    "Links de pagamento para cotações e um fluxo de Contact sales",
  ]),
  entry("store.login", "store-and-portal", "community", "03", [
    "Customer sign-in with Google, GitHub and magic link",
    "Ingreso del cliente con Google, GitHub y magic link",
    "Login do cliente com Google, GitHub e magic link",
  ]),
  entry("store.support-levels", "store-and-portal", "community", "03", [
    "Support levels sold as an add-on",
    "Niveles de soporte como add-on",
    "Níveis de suporte como add-on",
  ]),
  entry(
    "store.providers",
    "store-and-portal",
    "enterprise",
    "08",
    [
      "Additional payment sources: Paddle, Polar and Lemon Squeezy (closing on 2027-03-31)",
      "Fuentes de pago adicionales: Paddle, Polar y Lemon Squeezy (cierra el 2027-03-31)",
      "Fontes de pagamento adicionais: Paddle, Polar e Lemon Squeezy (encerra em 2027-03-31)",
    ],
    "store.providers",
  ),
  entry("whitelabel.brand", "whitelabel", "community", "03", [
    "Your brand, domain, emails, texts and templates in the store, portal and SDK messages",
    "Tu marca, dominio, emails, textos y plantillas en la tienda, el portal y los mensajes del SDK",
    "Sua marca, domínio, emails, textos e templates na loja, no portal e nas mensagens do SDK",
  ]),
  entry(
    "brands.multiple",
    "whitelabel",
    "enterprise",
    "07",
    [
      "Several brands per vendor, one per product or market",
      "Varias marcas por vendor, una por producto o mercado",
      "Várias marcas por vendor, uma por produto ou mercado",
    ],
    "brands.multiple",
  ),
  entry("whitelabel.domain", "whitelabel", "cloud", "05", [
    "Custom domain with automatic TLS (paid cloud plans)",
    "Dominio propio con TLS automático (planes de cloud de pago)",
    "Domínio próprio com TLS automático (planos de cloud pagos)",
  ]),
  entry("trials.core", "trials", "community", "03", [
    "Trials from the store and from your product, with your own and sales extensions and abuse protection",
    "Trials desde la tienda y desde tu producto, con extensión propia y de ventas y protección contra abuso",
    "Trials a partir da loja e do seu produto, com extensão própria e de vendas e proteção contra abuso",
  ]),
  entry("modes.test-live", "test-and-live", "community", "01", [
    "Test mode and live mode with their own roots, keys, customers, webhooks and Stripe account",
    "Modo test y modo live con raíces, keys, clientes, webhooks y cuenta de Stripe propios",
    "Modo test e modo live com raízes, keys, clientes, webhooks e conta Stripe próprios",
  ]),
  entry("dev.wizard", "test-and-live", "community", "02", [
    "Setup wizard with catalog templates and a first verify measured in the dashboard",
    "Wizard de configuración con plantillas de catálogo y primer verify medido en el dashboard",
    "Wizard de configuração com templates de catálogo e primeiro verify medido no dashboard",
  ]),
  entry(
    "products.environments",
    "test-and-live",
    "enterprise",
    "07",
    [
      "Extra environments besides test and live, such as staging",
      "Entornos extra además de test y live, como staging",
      "Ambientes extras além de test e live, como staging",
    ],
    "products.environments",
  ),
  entry("dev.sdks", "developers", "community", "02", [
    "TypeScript and Go SDKs with has, limit, require and upgradeUrl",
    "SDKs de TypeScript y Go con has, limit, require y upgradeUrl",
    "SDKs de TypeScript e Go com has, limit, require e upgradeUrl",
  ]),
  entry("dev.helpers", "developers", "community", "02", [
    "Middleware and React helpers and a ready-made license screen",
    "Helpers de middleware y React y una pantalla de licencia lista",
    "Helpers de middleware e React e uma tela de licença pronta",
  ]),
  entry("dev.cli", "developers", "community", "02", [
    "CLI with init, dev, codegen and listen, so you develop against signed licenses without a server",
    "CLI con init, dev, codegen y listen, para desarrollar con licencias firmadas sin servidor",
    "CLI com init, dev, codegen e listen, para desenvolver com licenças assinadas sem servidor",
  ]),
  entry("dev.mcp", "developers", "community", "02", [
    "MCP server to operate licenses from an AI agent, with a confirmation before anything is written",
    "Servidor MCP para operar licencias desde un agente de AI, con confirmación antes de escribir",
    "Servidor MCP para operar licenças a partir de um agente de AI, com confirmação antes de escrever",
  ]),
  entry("dev.errors", "developers", "community", "01", [
    "Errors with a next step in the SDK, the API and the CLI",
    "Errores con siguiente paso en el SDK, la API y el CLI",
    "Erros com próximo passo no SDK, na API e no CLI",
  ]),
  entry("dev.api", "developers", "community", "01", [
    "REST API /v1 with OpenAPI and idempotency, and signed webhooks with retries",
    "API REST /v1 con OpenAPI e idempotencia, y webhooks firmados con reintentos",
    "API REST /v1 com OpenAPI e idempotência, e webhooks assinados com novas tentativas",
  ]),
  entry("format.open", "developers", "community", "F", [
    "Open format with test vectors, reference verifiers and a conformance runner",
    "Formato abierto con test vectors, verificadores de referencia y un runner de conformidad",
    "Formato aberto com test vectors, verificadores de referência e um runner de conformidade",
  ]),
  entry(
    "events.siem",
    "developers",
    "enterprise",
    "07",
    ["Event export to a SIEM", "Exportación de eventos a un SIEM", "Exportação de eventos para um SIEM"],
    "events.siem",
  ),
  entry("usage.reporting", "usage", "community", "06", [
    "Usage by heartbeat, observed maximum and limit alerts",
    "Uso por heartbeat, máximo observado y alertas de límite",
    "Uso por heartbeat, máximo observado e alertas de limite",
  ]),
  entry("reports.basic", "usage", "community", "03", [
    "Reports of issued licenses, estimated revenue and trials",
    "Reportes de licencias emitidas, ingresos estimados y trials",
    "Relatórios de licenças emitidas, receita estimada e trials",
  ]),
  entry(
    "usage.metering",
    "usage",
    "enterprise",
    "06",
    [
      "Usage-based billing (every cloud plan includes it)",
      "Facturación por uso (todos los planes de cloud la incluyen)",
      "Cobrança por uso (todos os planos de cloud incluem)",
    ],
    "usage.metering",
  ),
  entry(
    "reports.advanced",
    "usage",
    "enterprise",
    "07",
    [
      "Advanced reports: cohorts, trial conversion and churn, with export",
      "Reportes avanzados: cohortes, conversión de trials y churn, con exportación",
      "Relatórios avançados: coortes, conversão de trials e churn, com exportação",
    ],
    "reports.advanced",
  ),
  entry(
    "resellers.issuers",
    "resellers",
    "enterprise",
    "07",
    [
      "Resellers with their own issuer, ceilings and brand",
      "Revendedores con su propio issuer, techos y marca",
      "Revendedores com seu próprio issuer, tetos e marca",
    ],
    "resellers.issuers",
  ),
  entry(
    "resellers.brands",
    "resellers",
    "enterprise",
    "07",
    ["Signed distribution brand", "Marca de distribución firmada", "Marca de distribuição assinada"],
    "resellers.brands",
  ),
  entry(
    "resellers.reports",
    "resellers",
    "enterprise",
    "07",
    [
      "Signed emission report for royalties",
      "Reporte de emisión firmado para regalías",
      "Relatório de emissão assinado para royalties",
    ],
    "resellers.reports",
  ),
  entry("instance.install", "self-hosted-and-cloud", "community", "01", [
    "Server, dashboard, store, portal and Postgres from one command, with several replicas on the same database",
    "Servidor, dashboard, tienda, portal y Postgres con un comando, con varias réplicas sobre la misma base",
    "Servidor, dashboard, loja, portal e Postgres com um comando, com várias réplicas sobre o mesmo banco",
  ]),
  entry("organization.core", "self-hosted-and-cloud", "community", "01", [
    "Users, roles, required 2FA, API keys per mode with scopes and an audit of events",
    "Usuarios, roles, 2FA obligatorio, API keys por modo con scopes y auditoría de eventos",
    "Usuários, roles, 2FA obrigatório, API keys por modo com scopes e auditoria de eventos",
  ]),
  entry(
    "instance.ha",
    "self-hosted-and-cloud",
    "enterprise",
    "07",
    [
      "High availability with a documented and tested failover",
      "Alta disponibilidad con failover documentado y probado",
      "Alta disponibilidade com failover documentado e testado",
    ],
    "instance.ha",
  ),
  entry(
    "audit.advanced",
    "self-hosted-and-cloud",
    "enterprise",
    "07",
    [
      "Advanced audit: long retention, export and search",
      "Auditoría avanzada: retención larga, exportación y búsqueda",
      "Auditoria avançada: retenção longa, exportação e busca",
    ],
    "audit.advanced",
  ),
  entry(
    "auth.sso",
    "self-hosted-and-cloud",
    "enterprise",
    "07",
    ["SSO with SAML and OIDC, and SCIM", "SSO con SAML y OIDC, y SCIM", "SSO com SAML e OIDC, e SCIM"],
    "auth.sso",
  ),
  entry(
    "auth.productRoles",
    "self-hosted-and-cloud",
    "enterprise",
    "07",
    ["Permissions per product", "Permisos por producto", "Permissões por produto"],
    "auth.productRoles",
  ),
  entry(
    "data.portability",
    "self-hosted-and-cloud",
    "enterprise",
    "05",
    [
      "Full import and export, including import from Keygen (every cloud plan includes it)",
      "Import y export completos, incluido el import desde Keygen (todos los planes de cloud lo incluyen)",
      "Import e export completos, incluindo o import do Keygen (todos os planos de cloud incluem)",
    ],
    "data.portability",
  ),
  entry(
    "distribution.artifacts",
    "self-hosted-and-cloud",
    "enterprise",
    "08",
    [
      "Downloads and artifacts gated by the license",
      "Descargas y artefactos condicionados a la licencia",
      "Downloads e artefatos condicionados à licença",
    ],
    "distribution.artifacts",
  ),
  entry("cloud.managed", "self-hosted-and-cloud", "cloud", "05", [
    "Managed multi-vendor control plane with updates, backups and custody of keys",
    "Plano de control multi-vendor administrado, con actualizaciones, backups y custodia de claves",
    "Plano de controle multi-vendor gerenciado, com atualizações, backups e custódia de chaves",
  ]),
  entry("cloud.sla", "self-hosted-and-cloud", "cloud", "05", [
    "99.9% monthly availability with service credits on Growth and Scale",
    "Disponibilidad mensual del 99,9% con créditos de servicio en Growth y Scale",
    "Disponibilidade mensal de 99,9% com créditos de serviço no Growth e no Scale",
  ]),
];

export function entriesOf(area: ProductArea): CatalogEntry[] {
  return productCatalog.filter((item) => item.area === area);
}

export function entryById(id: string): CatalogEntry {
  const found = productCatalog.find((item) => item.id === id);
  if (found === undefined) {
    throw new Error(`product catalog has no entry ${id}`);
  }
  return found;
}

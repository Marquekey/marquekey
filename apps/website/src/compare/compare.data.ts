import { z } from "zod";

const isoDay = z.iso.date();

const sourceKind = z.enum(["official", "aggregator"]);

const row = z.strictObject({
  claim: z.string().min(1),
  source: z.url(),
  sourceKind,
  checkedAt: isoDay,
  marquekey: z.strictObject({ en: z.string().min(1), es: z.string().min(1), "pt-BR": z.string().min(1) }).optional(),
});

const competitor = z.strictObject({
  slug: z.enum(["keygen", "keygate", "cryptolens", "licensespring", "polar", "gumroad", "paddle"]),
  name: z.string().min(1),
  site: z.url(),
  strengths: z.array(row).min(1),
  differences: z.array(row),
});

export type CompareRow = z.infer<typeof row>;
export type Competitor = z.infer<typeof competitor>;

export const legalReviewedAt: string | null = null;

export const competitors: readonly Competitor[] = z.array(competitor).parse([
  {
    slug: "keygen",
    name: "Keygen",
    site: "https://keygen.sh",
    strengths: [
      {
        claim: "A complete licensing API, documented as a public reference.",
        source: "https://keygen.sh/docs/api/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim: "Offline licensing with cryptographic license files and keys.",
        source: "https://keygen.sh/docs/api/cryptography/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim: "Keygen Relay distributes node-locked licenses in offline and air-gapped environments.",
        source: "https://keygen.sh/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim: "Free Dev plan on Keygen Cloud, up to 100 active licenses (ALU) and 10 releases.",
        source: "https://keygen.sh/pricing/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim:
          "Self-hosting is documented, and the Community edition runs on Postgres 13 or later and Redis 6.2 or later.",
        source: "https://keygen.sh/docs/self-hosting/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim: "The dashboard, Portal, is a separate repository under Apache 2.0.",
        source: "https://github.com/keygen-sh",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
    differences: [
      {
        claim: "The core is under the Fair Core License, and each version becomes Apache 2.0 after two years.",
        source: "https://keygen.sh/blog/keygen-is-now-fair-source/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "The code is Apache 2.0 from day one. Only the enterprise folders have their own license.",
          es: "El código es Apache 2.0 desde el primer día. Solo las carpetas enterprise tienen su propia licencia.",
          "pt-BR": "O código é Apache 2.0 desde o primeiro dia. Só as pastas enterprise têm licença própria.",
        },
      },
      {
        claim: "Self-hosting needs Postgres and Redis.",
        source: "https://keygen.sh/docs/self-hosting/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "marquekey needs only Postgres. Jobs run on the same database.",
          es: "marquekey solo necesita Postgres. Los jobs corren sobre la misma base.",
          "pt-BR": "O marquekey só precisa de Postgres. Os jobs rodam no mesmo banco.",
        },
      },
      {
        claim:
          "Request logs, event logs, environments, permissions, import and export, an OCI registry and SSO are Enterprise Edition features.",
        source: "https://keygen.sh/docs/self-hosting/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Environments, permissions per product, SSO and import and export are enterprise too. Event history and audit are in Community. marquekey does not run an OCI registry: it gates downloads and you bring your own registry.",
          es: "Environments, permisos por producto, SSO y import y export también son enterprise. El historial de eventos y la auditoría están en Community. marquekey no opera un registry OCI: condiciona descargas y tú pones tu propio registry.",
          "pt-BR":
            "Environments, permissões por produto, SSO e import e export também são enterprise. O histórico de eventos e a auditoria estão no Community. O marquekey não opera um registry OCI: condiciona downloads e você traz seu próprio registry.",
        },
      },
      {
        claim: "The Whitelabel API is a paid add-on, 995 USD per year per domain.",
        source: "https://keygen.sh/pricing/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Your brand, domain, emails and texts are in Community. Custom domains in Cloud need a paid plan.",
          es: "Tu marca, dominio, emails y textos están en Community. Los dominios propios en Cloud exigen un plan de pago.",
          "pt-BR":
            "Sua marca, domínio, emails e textos estão no Community. Domínios próprios no Cloud exigem um plano pago.",
        },
      },
    ],
  },
  {
    slug: "keygate",
    name: "Keygate",
    site: "https://github.com/tabloy/keygate",
    strengths: [
      {
        claim: "Go and Postgres without Redis, and signed tokens for offline verification.",
        source: "https://github.com/tabloy/keygate",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
    differences: [
      {
        claim:
          "AGPL v3 with an extra term that keeps the Powered by Keygate attribution. A commercial license lifts it.",
        source: "https://github.com/tabloy/keygate",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Apache 2.0, and nobody sees marquekey unless the vendor wants it. Only the Dev plan of Cloud shows a discreet Powered by.",
          es: "Apache 2.0, y nadie ve marquekey salvo que el vendor lo quiera. Solo el plan Dev de Cloud muestra un Powered by discreto.",
          "pt-BR":
            "Apache 2.0, e ninguém vê o marquekey a menos que o vendor queira. Só o plano Dev do Cloud mostra um Powered by discreto.",
        },
      },
      {
        claim: "The README does not describe a reseller program.",
        source: "https://github.com/tabloy/keygate",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Resellers with their own issuer, ceilings and brand are an enterprise capability.",
          es: "Los revendedores con su propio issuer, techos y marca son una capability enterprise.",
          "pt-BR": "Revendedores com seu próprio issuer, tetos e marca são uma capability enterprise.",
        },
      },
    ],
  },
  {
    slug: "cryptolens",
    name: "Cryptolens (Devolens)",
    site: "https://devolens.com",
    strengths: [
      {
        claim: "A free environment, limited to 10 active keys, to develop against.",
        source: "https://devolens.com/pricing",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
    differences: [
      {
        claim:
          "Current plans are Business at 299 EUR per month (5,000 active licenses), Scale at 699 EUR (10,000) and Enterprise on request.",
        source: "https://devolens.com/pricing",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Community self-hosted has no caps on licenses or activations. Cloud plans are priced by active licenses.",
          es: "Community autoalojado no tiene límites de licencias ni de activaciones. Los planes de Cloud se cobran por licencias activas.",
          "pt-BR":
            "O Community auto-hospedado não tem limites de licenças nem de ativações. Os planos do Cloud são cobrados por licenças ativas.",
        },
      },
    ],
  },
  {
    slug: "licensespring",
    name: "LicenseSpring",
    site: "https://licensespring.com",
    strengths: [
      {
        claim:
          "Offline activation by file, air-gapped activation by code, and floating licenses in cloud and on-premise.",
        source: "https://licensespring.com/pricing",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
    differences: [
      {
        claim:
          "The pricing page lists Free, Business Starter at 199 USD, Business Plus at 750 USD and Enterprise on request.",
        source: "https://licensespring.com/pricing",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Community has no caps. Floating licenses are enterprise.",
          es: "Community no tiene límites. Las licencias flotantes son enterprise.",
          "pt-BR": "O Community não tem limites. Licenças flutuantes são enterprise.",
        },
      },
      {
        claim:
          "Its own comparison page says plans start at 99 USD per month. This contradicts its pricing page, and both are shown as published.",
        source: "https://licensespring.com/compare/alternative-to-revenera-flexera",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
  },
  {
    slug: "polar",
    name: "Polar",
    site: "https://polar.sh",
    strengths: [
      {
        claim: "Open source under Apache 2.0.",
        source: "https://github.com/polarsource/polar",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
      {
        claim:
          "A merchant of record with license keys as a benefit: activation limits, usage limits and revocation when a subscription ends.",
        source: "https://polar.sh/docs/features/benefits/license-keys",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "marquekey is not a merchant of record and does not settle taxes. It uses your own Stripe account.",
          es: "marquekey no es merchant of record ni liquida impuestos. Usa tu propia cuenta de Stripe.",
          "pt-BR": "O marquekey não é merchant of record e não recolhe impostos. Usa a sua própria conta Stripe.",
        },
      },
    ],
    differences: [
      {
        claim: "Keys are validated with a call to the Polar API.",
        source: "https://polar.sh/docs/features/benefits/license-keys",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "A license is a signed document verified on the customer machine, with no network.",
          es: "Una licencia es un documento firmado que se verifica en la máquina del cliente, sin red.",
          "pt-BR": "Uma licença é um documento assinado verificado na máquina do cliente, sem rede.",
        },
      },
      {
        claim:
          "Fees are 5% + 50 cents on Starter, 3.8% + 40 on Pro, 3.6% + 35 on Growth and 3.4% + 30 on Scale, plus 1.5% on cards outside the US.",
        source: "https://polar.sh/docs/merchant-of-record/fees",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "marquekey takes no cut of your sales.",
          es: "marquekey no se queda con una parte de tus ventas.",
          "pt-BR": "O marquekey não fica com uma parte das suas vendas.",
        },
      },
    ],
  },
  {
    slug: "gumroad",
    name: "Gumroad",
    site: "https://gumroad.com",
    strengths: [
      {
        claim: "A simple public endpoint to verify a license key: POST /v2/licenses/verify.",
        source: "https://gumroad.com/api#licenses",
        sourceKind: "official",
        checkedAt: "2026-11-25",
      },
    ],
    differences: [
      {
        claim: "Verification is an online call, and each call increments a use counter.",
        source: "https://gumroad.com/api#licenses",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "Verification is offline. The server is used to activate and refresh.",
          es: "La verificación es offline. El servidor se usa para activar y refrescar.",
          "pt-BR": "A verificação é offline. O servidor é usado para ativar e atualizar.",
        },
      },
    ],
  },
  {
    slug: "paddle",
    name: "Paddle",
    site: "https://www.paddle.com",
    strengths: [
      {
        claim: "Merchant of record: it manages payments, tax and compliance.",
        source: "https://www.paddle.com/",
        sourceKind: "official",
        checkedAt: "2026-11-25",
        marquekey: {
          en: "marquekey is not a merchant of record. You can sell through Paddle with the enterprise store.providers capability and marquekey issues the license.",
          es: "marquekey no es merchant of record. Puedes vender con Paddle con la capability enterprise store.providers y marquekey emite la licencia.",
          "pt-BR":
            "O marquekey não é merchant of record. Você pode vender pelo Paddle com a capability enterprise store.providers e o marquekey emite a licença.",
        },
      },
    ],
    differences: [],
  },
]);

export function competitorBySlug(slug: string): Competitor {
  const found = competitors.find((item) => item.slug === slug);
  if (found === undefined) {
    throw new Error(`unknown competitor ${slug}`);
  }
  return found;
}

export const MAX_ROW_AGE_DAYS = 90;

export function allRows(): { slug: string; row: CompareRow }[] {
  return competitors.flatMap((item) =>
    [...item.strengths, ...item.differences].map((row) => ({ slug: item.slug, row })),
  );
}

export function staleRows(
  today: Date,
  maxAgeDays = MAX_ROW_AGE_DAYS,
): { slug: string; row: CompareRow; ageDays: number }[] {
  return allRows()
    .map(({ slug, row }) => ({
      slug,
      row,
      ageDays: Math.floor((today.getTime() - Date.parse(`${row.checkedAt}T00:00:00Z`)) / 86_400_000),
    }))
    .filter((item) => item.ageDays > maxAgeDays);
}

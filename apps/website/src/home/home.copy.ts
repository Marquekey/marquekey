import { EXAMPLE } from "../infra/example.ts";
import { type LocalizedCopy, localePath, type Widen } from "../infra/i18n.ts";
import { SITE_ORIGIN, siteConfig } from "../infra/site.config.ts";

const en = {
  seo: {
    title: "marquekey · Sell your self-hosted software like a SaaS",
    description:
      "Signed licenses that verify offline, a branded store you can switch on, and test and live mode. Open source licensing for software on your customers' servers.",
  },
  softwareApplication: {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: siteConfig.name,
    url: SITE_ORIGIN,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux",
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    description:
      "Open source licensing for software that runs on your customer's infrastructure: signed licenses that verify offline, activations, test and live mode, and a whitelabel store and portal.",
  },
  hero: {
    headline: "Sell your self-hosted software like a SaaS.",
    lead: "Define your features, paste three lines into your app and start charging, with signed licenses that work offline and a branded store you turn on only if you want it.",
    primary: "Start issuing licenses",
    secondary: "Read the docs",
    note: "Open source. Free to self-host, with no caps on licenses or activations. Built for AI products that run on your customer's hardware, too.",
    keyLabel: "One key. Everything it unlocks, signed.",
    keySummary:
      "A license key, mk_lic_live_xTFNNroBG4tqo7UjO9Pn9QeqUR3rcCq2mEDM83sH1I0. Each part of it points to what the signed license carries: live mode, the features sso, audit.export and environments, 25 seats and 3 instances, an expiry on October 22, 2027 with 14 days of grace, and a hybrid post-quantum signature verified offline.",
    keyPrefix: "mk_lic_live_",
    keyValid: "Valid license",
    keyGroups: ["xTFNNroBG4t", "qo7UjO9Pn9Q", "eqUR3rcCq2m", "EDM83sH1I0"],
    keyParts: [
      { claim: "mod", value: "live" },
      { claim: "features", value: "sso, audit.export, environments" },
      { claim: "limits", value: "25 seats, 3 instances" },
      { claim: "exp + grace", value: "Oct 22, 2027, +14 days" },
      { claim: "mldsa65-ed25519", value: "Verified offline" },
    ],
    aiLabel: "Ask your AI agent",
    aiQuestion: "Why can't Northwind Labs activate a new server?",
    aiAnswer: "instance_limit_reached: all 3 activations are in use",
    aiVia: "via marquekey mcp",
    agent: {
      summary:
        "A chat with an AI agent. The vendor asks why Northwind Labs cannot activate a new server. The agent calls the marquekey MCP tool explain_activation_failure and answers that all 3 activations of the license are in use.",
    },
    marquee: [
      [
        '"features": ["sso", "audit.export"]',
        "mk_lic_live_xTFNNroBG4tqo7UjO9Pn9QeqUR3rcCq2mEDM83sH1I0",
        '"grace": 1209600',
        "license+jwt",
        '"limits": { "seats": 25 }',
        "verified offline",
      ],
      [
        "mkb1~eyJhbGciOiJtbGRzYTY1...",
        '"mod": "live"',
        "mk_pub_live_V9xD...",
        '"exp": 1824163200',
        "issuer+jwt",
        '"cus": "cus_northwind"',
      ],
      [
        '"term": { "kind": "subscription" }',
        "mk_lic_test_m7Df4YDrIa8QjEG12RNgram8UIJAtea9T4bFEKGgOvQ",
        `"aud": "${EXAMPLE.product}"`,
        "mldsa65-ed25519",
        '"features": ["ai.models"]',
        "renewAfter",
      ],
      [
        "ML-DSA-65 + Ed25519",
        '"limits": { "instances": 3 }',
        "mk_pub_test_7Hq2...",
        '"plan": "plan_business"',
        "revocation+jwt",
        '"iat": 1792627200',
      ],
      [
        '"src": "https://licenses.acme.dev"',
        "mk_lic_live_fSwgV0NcgLbQfcxmw7vqY6jkz27RP5fytabSFRydXns",
        '"mod": "test"',
        "license+jwt",
        '"grace": 0',
        "verified offline",
      ],
      [
        "mkb1~eyJhbGciOiJtbGRzYTY1...",
        '"features": ["sso", "environments", "backups"]',
        "mk_pub_live_V9xD...",
        "issuer+jwt",
        '"exp": 1795219200',
      ],
    ],
    typ: "license+jwt",
    holderLabel: "Issued to",
    holder: "Vendors whose software runs on their customer's infrastructure",
    claims: [
      { key: "features", value: "Yours, gated by name" },
      { key: "exp + grace", value: "Verifies offline, no call home" },
      { key: "src", value: "Your store, your domain" },
      { key: "mod", value: "Test and live, kept apart" },
    ],
    signatureLabel: "Hybrid signature",
    signature: "Zm9yIHRoZSBvbmVzIHdobyBzaGlwIHRvIG90aGVyIHBlb3BsZSdzIHNlcnZlcnM",
    checking: "Checking the signature",
    verified: "Verified offline",
    seal: "SIGNED WITH ML-DSA-65 + ED25519 · VERIFIES OFFLINE · ",
  },
  document: {
    summary:
      "A signed license for Acme Deploy, Business plan, issued to Northwind Labs in live mode. It unlocks SSO, audit export and environments for 25 seats, renews after November 21, 2026 and expires on October 22, 2027 with 14 days of grace. The app verifies the signature offline with its embedded public key.",
    typ: "license+jwt",
    mode: "Live",
    product: "Acme Deploy",
    plan: "Business",
    customerLabel: "Issued to",
    customer: "Northwind Labs",
    featuresLabel: "Features",
    features: ["sso", "audit.export", "environments"],
    fields: [
      { label: "Seats", value: "25" },
      { label: "Renews after", value: "Nov 21, 2026" },
      { label: "Expires", value: "Oct 22, 2027" },
      { label: "Grace", value: "14 days" },
    ],
    signatureLabel: "Hybrid signature",
    signature: "q3Vt7cX0yF2mPj8w…Rk4LbN1sZa9eH6",
    verified: "Verified offline with the embedded public key",
    caption: "What your app holds after the first activation",
  },
  how: {
    title: "Three lines. Then you can charge.",
    leadBefore: "What happens between",
    leadCode: "Marquekey.load()",
    leadAfter: "and your customer's first renewal.",
    steps: [
      {
        title: "Define what you sell",
        body: "Create a product in the Store Dashboard and list its features and limits as data. Plans group them. Nothing about your catalog lives in our code.",
      },
      {
        title: "Paste the snippet",
        body: "The dashboard gives you the snippet with your product id and public key already filled in. Your app loads the license and asks what it unlocks.",
      },
      {
        title: "Turn on the store",
        body: "Switch on the Client Store with your Stripe account, or keep selling by contract and issue licenses from the dashboard or the API.",
      },
    ],
    codeLabel: "app.ts",
    code: [
      { lines: ['import { Marquekey } from "@marquekey/sdk";'], note: "One package. SDKs for TypeScript and Go." },
      {
        lines: [
          "const license = await Marquekey.load({",
          '  product: "prod_01JB...",',
          '  publicKey: "mk_pub_test_...",',
          "});",
        ],
        note: "Activates once, then verifies the signed document on the machine.",
      },
      { lines: ['if (license.has("sso")) enableSso();'], note: "Your features, gated by name." },
    ],
    marque:
      "A letter of marque was the signed paper that let a ship sail and trade. A marquekey license does the same for your software.",
    voyageSummary:
      "A ship sails a charted route through three ports, one for each step: define what you sell, paste the snippet, turn on the store.",
    ports: ["Define", "Paste", "Charge"],
    initPrefix: "Or let the CLI write it for you:",
    initCommand: "npx marquekey init",
  },
  product: {
    title: "Licensing that keeps working on someone else's server.",
    lead: "marquekey is to licensing what Stripe is to payments: the parts every vendor rebuilds, done once and open source.",
    pillars: [
      {
        id: "offline",
        title: "Works when your server doesn't.",
        body: "Your customer's install keeps its last good document until it expires, plus grace. It verifies the signature locally, so an outage on your side never locks anyone out.",
        visual: {
          summary:
            "A timeline of one license document: issued, renews after 30 days, expires, then a grace period. A stretch where the license server is down falls inside the valid period, and the app keeps verifying.",
          issued: "issued",
          renew: "renewAfter",
          exp: "exp",
          grace: "grace",
          outage: "Your server is down",
          still: "Still verified",
          states: ["Verified offline", "Server down, still verified", "Expired, running on grace"],
          now: "now",
        },
      },
      {
        id: "whitelabel",
        title: "Your brand. Not ours.",
        body: "Store, portal, emails, domain and SDK messages carry your name. The store and the portal are switches: turn on only what you want your customers to see.",
        visual: {
          summary:
            "Four settings: Client Store on, Client Portal on, the domain store.acme.dev and emails sent from billing@acme.dev.",
          rows: [
            { label: "Client Store", value: "On", on: true },
            { label: "Client Portal", value: "On", on: true },
            { label: "Domain", value: "store.acme.dev", on: true },
            { label: "Emails from", value: "billing@acme.dev", on: true },
          ],
        },
      },
      {
        id: "modes",
        title: "Test mode and live mode, kept apart.",
        body: "Each mode has its own root, keys, customers, licenses, webhooks and Stripe account. A test document never verifies with a live key, so a production build rejects test licenses without extra code.",
        visual: {
          summary:
            "A test public key and a live public key. A test license checked against the live key is rejected with mode_mismatch.",
          test: "mk_pub_test_7Hq2…",
          live: "mk_pub_live_V9xD…",
          testLabel: "Test",
          liveLabel: "Live",
          check: "test license, live key",
          result: "mode_mismatch",
          buildLabel: "Production build uses",
          licenseLabel: "Customer pastes a",
          verified: "verified",
          licenseOptions: ["Test license", "Live license"],
        },
      },
    ],
  },
  useCases: {
    title: "Built for software that runs where you can't reach it.",
    lead: "If your customers install it, marquekey can license it.",
    items: [
      {
        title: "AI on-prem",
        body: "Models and tools on the customer's hardware. Limits per feature, typed metadata such as allowed models and regions, reported usage.",
      },
      {
        title: "Open-core products",
        body: "An Apache project with an enterprise folder that needs to charge. Gate each feature, offer a trial, link to your store.",
      },
      {
        title: "Self-hosted and on-prem",
        body: "Software your customer runs in their own network, air-gapped included. Activate by file or pasted text, report usage without a connection.",
      },
      {
        title: "Desktop apps, CLIs and plugins",
        body: "Sold per install. Activations per device, limits per license and automatic renewal.",
      },
      {
        title: "Vendors with resellers",
        body: "Regional partners and MSPs, each issuing licenses with their own issuer and brand, with signed emission reports for royalties.",
      },
      {
        title: "Sold by contract",
        body: "Enterprise software without self-service. No store, licenses from the dashboard or the API, and a portal for your customers.",
      },
    ],
  },
  format: {
    title: "A license format you can leave with.",
    lead: "An open JWT profile with test vectors and verifiers in several languages. The licenses you issue today keep verifying even if you stop using marquekey.",
    exampleLabel: "A license bundle, split by part",
    parts: [
      {
        name: "certificate",
        text: "eyJhbGciOiJtbGRzYTY1LWVkMjU1MTkiLCJ0eXAiOiJpc3N1ZXIrand0Iiwia2lkIjoi….eyJpc3MiOiJBZGxLY1BUWHZ1SjFxdndVNkdFcGZReEdDbDlCSE…",
      },
      {
        name: "license",
        text: "eyJhbGciOiJtbGRzYTY1LWVkMjU1MTkiLCJ0eXAiOiJsaWNlbnNlK2p3dCIsImtpZCI6….eyJpc3MiOiJpc3NfMDFKQjdRMk00WDhaM0Q1RjZHN0g4SjlLME…",
      },
    ],
    prefix: "mkb1",
    decodedLabel: "Decoded",
    pick: "Pick a part to decode it",
    decoded: {
      certificate: `{\n  "alg": "mldsa65-ed25519", "typ": "issuer+jwt", "kid": "${EXAMPLE.rootKid}"\n}\n{\n  "iss": "${EXAMPLE.rootKid}",\n  "sub": "${EXAMPLE.issuer.live}",\n  "aud": "${EXAMPLE.product}",\n  "mod": "live",\n  "mdl": ${EXAMPLE.issuerLifetime}\n}`,
      license: `{\n  "alg": "mldsa65-ed25519", "typ": "license+jwt", "kid": "${EXAMPLE.issuer.live}"\n}\n{\n  "iss": "${EXAMPLE.issuer.live}",\n  "aud": "${EXAMPLE.product}",\n  "mod": "live",\n  "features": ["sso", "audit.export", "environments"],\n  "limits": { "seats": 25, "instances": 3 },\n  "exp": 1824163200,\n  "grace": 1209600\n}`,
    },
    background: [
      [
        "eyJhbGciOiJtbGRzYTY1LWVkMjU1MTkiLCJ0eXAiOiJpc3N1ZXIrand0In0",
        "eyJzdWIiOiJpc3NfYWNtZV9saXZlXzAxIiwiYXVkIjoicHJvZF9hY21l",
        "q3Vt7cX0yF2mPj8wRk4LbN1sZa9eH6",
      ],
      [
        "eyJpc3MiOiJpc3NfYWNtZV9saXZlXzAxIiwibW9kIjoibGl2ZSJ9",
        "mkb1~",
        "ZXlKaGJHY2lPaUp0YkdSellUWTFMV1ZrTWpVMU1Ua2lMQ0owZVhBaU9pSnBj",
      ],
      ["eyJmZWF0dXJlcyI6WyJzc28iLCJhdWRpdC5leHBvcnQiXX0", "Rk4LbN1sZa9eH6q3Vt7cX0yF2mPj8w", "eyJncmFjZSI6MTIwOTYwMH0"],
    ],
    points: [
      {
        title: "ML-DSA-65 and Ed25519 together",
        body: "A compact JWS with a three-member header and a signature that is valid only when ML-DSA-65 and Ed25519 both verify, so breaking one of them is not enough to forge a license. Anything else in the header is rejected.",
      },
      {
        title: "A chain you control",
        body: "Your root signs issuers, issuers sign licenses. One verifier checks both the simple and the chained setup.",
      },
      {
        title: "Public test vectors",
        body: "Valid, expired, in grace, from another root, revoked issuer, tampered signature. Every verifier must agree on all of them.",
      },
    ],
    link: "Read the format spec",
  },
  pricing: {
    title: "Free to self-host. Pay when you grow.",
    lead: "Community has no caps on licenses or activations. Paid editions add what shows up when you grow: teams, resellers, SSO, high availability.",
    editionLabel: "Edition",
    includesLabel: "What it includes",
    forLabel: "For",
    priceLabel: "Price",
    editions: [
      {
        name: "Community",
        audience: "Every vendor",
        includes: "Licenses, activations, store, portal, whitelabel, test and live mode",
        price: "Free",
        free: true,
      },
      {
        name: "Custom",
        audience: "Growing teams, channels and contracts",
        includes:
          "Everything in Community, plus environments, advanced audit and reports, floating licenses, several brands, resellers, signed brands, emission reports, SSO, SCIM, metering, high availability, KMS, air-gapped at scale and an SLA",
        price: "Contact sales",
        free: false,
      },
    ],
    noCut: "marquekey takes no cut of your sales. Your customers pay through your own Stripe account.",
    cloud:
      "Prefer not to run the licensing server? marquekey Cloud runs the licensing server, store and portal for you, priced by active licenses.",
  },
  closing: {
    title: "Issue your first license today.",
    selfHosted: {
      title: "Self-hosted",
      body: "One command installs the server on your Linux machine. Everything builds from the open source repo.",
      command: siteConfig.installCommand,
    },
    cloud: {
      title: "Cloud",
      body: "We run the licensing server, store and portal; your software keeps running where your customers run it. Start in test mode for free and switch to live when you are ready to charge.",
      action: "Create an account",
      href: localePath("en", siteConfig.cloudRoute),
    },
    keys: [
      [
        "mk_lic_live_xTFNNroBG4tqo7UjO9Pn9QeqUR3rcCq2mEDM83sH1I0",
        "mk_lic_live_3n7lj8R6PZ0ETrD34MD8mnDgJo7vUjaEPp8T5NQigQE",
        "mk_lic_test_m7Df4YDrIa8QjEG12RNgram8UIJAtea9T4bFEKGgOvQ",
        "mk_lic_live_fSwgV0NcgLbQfcxmw7vqY6jkz27RP5fytabSFRydXns",
      ],
      [
        "mk_lic_test_yGIGNUM9jdeFGsWeVLuMW0CJhdZ0imIZg05rFWrgpCM",
        "mk_lic_live_IhuvcZx1j9Jdj5Mhx3Uv6r5UJTCOzaYAei4fcBnRoL4",
        "mk_lic_live_YUbOz6vQkmcUL1ymP1SSP29WW1mGEbI95KqzfsHudg8",
      ],
    ],
    tryPrefix: "Just want to see it work? No server needed:",
    tryCommand: siteConfig.devCommand,
    copy: "Copy",
    copied: "Copied",
  },
} as const;

export type HomeCopy = Widen<typeof en>;

const es: HomeCopy = {
  seo: {
    title: "marquekey · Vende tu software autoalojado como un SaaS",
    description:
      "Licencias firmadas que se verifican offline, tienda con tu marca que activas cuando quieras y modo test y live. Licenciamiento open source para software propio.",
  },
  softwareApplication: {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: siteConfig.name,
    url: SITE_ORIGIN,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux",
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    description:
      "Licenciamiento open source para software que corre en la infraestructura de tu cliente: licencias firmadas que se verifican offline, activaciones, modo test y live, y una tienda y un portal con tu marca.",
  },
  hero: {
    headline: "Vende tu software autoalojado como un SaaS.",
    lead: "Define tus funciones, pega tres líneas en tu app y empieza a cobrar, con licencias firmadas que funcionan offline y una tienda con tu marca que enciendes solo si quieres.",
    primary: "Empezar a emitir licencias",
    secondary: "Leer la documentación",
    note: "Open source. Gratis para autoalojar, sin límites de licencias ni de activaciones. Pensado también para productos de IA que corren en el hardware de tu cliente.",
    keyLabel: "Una clave. Todo lo que desbloquea, firmado.",
    keySummary:
      "Una clave de licencia, mk_lic_live_xTFNNroBG4tqo7UjO9Pn9QeqUR3rcCq2mEDM83sH1I0. Cada parte apunta a lo que lleva la licencia firmada: modo live, las funciones sso, audit.export y environments, 25 asientos y 3 instancias, un vencimiento el 22 de octubre de 2027 con 14 días de gracia, y una firma híbrida poscuántica verificada offline.",
    keyPrefix: en.hero.keyPrefix,
    keyValid: "Licencia válida",
    keyGroups: en.hero.keyGroups,
    keyParts: [
      { claim: "mod", value: "live" },
      { claim: "features", value: "sso, audit.export, environments" },
      { claim: "limits", value: "25 asientos, 3 instancias" },
      { claim: "exp + grace", value: "22 oct 2027, +14 días" },
      { claim: "mldsa65-ed25519", value: "Verificada offline" },
    ],
    aiLabel: "Pregúntale a tu agente de IA",
    aiQuestion: "¿Por qué Northwind Labs no puede activar un servidor nuevo?",
    aiAnswer: "instance_limit_reached: las 3 activaciones están en uso",
    aiVia: "vía marquekey mcp",
    agent: {
      summary:
        "Un chat con un agente de IA. El vendedor pregunta por qué Northwind Labs no puede activar un servidor nuevo. El agente llama a la herramienta MCP de marquekey explain_activation_failure y responde que las 3 activaciones de la licencia están en uso.",
    },
    marquee: en.hero.marquee,
    typ: en.hero.typ,
    holderLabel: "Emitida a",
    holder: "Vendedores cuyo software corre en la infraestructura de sus clientes",
    claims: [
      { key: "features", value: "Las tuyas, protegidas por nombre" },
      { key: "exp + grace", value: "Se verifica offline, sin llamar a casa" },
      { key: "src", value: "Tu tienda, tu dominio" },
      { key: "mod", value: "Test y live, separados" },
    ],
    signatureLabel: "Firma híbrida",
    signature: en.hero.signature,
    checking: "Comprobando la firma",
    verified: "Verificada offline",
    seal: "FIRMADO CON ML-DSA-65 + ED25519 · SE VERIFICA OFFLINE · ",
  },
  document: {
    summary:
      "Una licencia firmada de Acme Deploy, plan Business, emitida a Northwind Labs en modo live. Desbloquea SSO, exportación de auditoría y environments para 25 asientos, se renueva después del 21 de noviembre de 2026 y vence el 22 de octubre de 2027 con 14 días de gracia. La app verifica la firma offline con su clave pública incrustada.",
    typ: en.document.typ,
    mode: "Live",
    product: en.document.product,
    plan: "Business",
    customerLabel: "Emitida a",
    customer: en.document.customer,
    featuresLabel: "Funciones",
    features: en.document.features,
    fields: [
      { label: "Asientos", value: "25" },
      { label: "Se renueva después de", value: "21 nov 2026" },
      { label: "Vence", value: "22 oct 2027" },
      { label: "Gracia", value: "14 días" },
    ],
    signatureLabel: "Firma híbrida",
    signature: en.document.signature,
    verified: "Verificada offline con la clave pública incrustada",
    caption: "Lo que tu app guarda tras la primera activación",
  },
  how: {
    title: "Tres líneas. Y ya puedes cobrar.",
    leadBefore: "Lo que pasa entre",
    leadCode: "Marquekey.load()",
    leadAfter: "y la primera renovación de tu cliente.",
    steps: [
      {
        title: "Define lo que vendes",
        body: "Crea un producto en el Store Dashboard y lista sus funciones y límites como datos. Los planes los agrupan. Nada de tu catálogo vive en nuestro código.",
      },
      {
        title: "Pega el snippet",
        body: "El panel te da el snippet con el id de tu producto y tu clave pública ya completados. Tu app carga la licencia y pregunta qué desbloquea.",
      },
      {
        title: "Enciende la tienda",
        body: "Activa el Client Store con tu cuenta de Stripe, o sigue vendiendo por contrato y emite licencias desde el panel o la API.",
      },
    ],
    codeLabel: "app.ts",
    code: [
      { lines: en.how.code[0].lines, note: "Un solo paquete. SDKs para TypeScript y Go." },
      { lines: en.how.code[1].lines, note: "Se activa una vez y luego verifica el documento firmado en la máquina." },
      { lines: en.how.code[2].lines, note: "Tus funciones, protegidas por nombre." },
    ],
    marque:
      "Una patente de corso era el documento firmado que permitía a un barco navegar y comerciar. Una licencia de marquekey hace lo mismo por tu software.",
    voyageSummary:
      "Un barco sigue una ruta trazada por tres puertos, uno por cada paso: definir lo que vendes, pegar el snippet, encender la tienda.",
    ports: ["Definir", "Pegar", "Cobrar"],
    initPrefix: "O deja que la CLI lo escriba por ti:",
    initCommand: en.how.initCommand,
  },
  product: {
    title: "Licencias que siguen funcionando en el servidor de otro.",
    lead: "marquekey es al licenciamiento lo que Stripe es a los pagos: las piezas que todo vendedor reconstruye, hechas una sola vez y open source.",
    pillars: [
      {
        id: "offline",
        title: "Funciona cuando tu servidor no.",
        body: "La instalación de tu cliente conserva su último documento válido hasta que vence, más la gracia. Verifica la firma de forma local, así que una caída de tu lado nunca deja a nadie bloqueado.",
        visual: {
          summary:
            "Una línea de tiempo de un documento de licencia: emitido, se renueva tras 30 días, vence y luego un periodo de gracia. Un tramo en que el servidor de licencias está caído cae dentro del periodo válido, y la app sigue verificando.",
          issued: "emitida",
          renew: "renewAfter",
          exp: "exp",
          grace: "gracia",
          outage: "Tu servidor está caído",
          still: "Sigue verificada",
          states: ["Verificada offline", "Servidor caído, sigue verificada", "Vencida, funcionando en gracia"],
          now: "ahora",
        },
      },
      {
        id: "whitelabel",
        title: "Tu marca. No la nuestra.",
        body: "La tienda, el portal, los correos, el dominio y los mensajes del SDK llevan tu nombre. La tienda y el portal son interruptores: enciende solo lo que quieres que vean tus clientes.",
        visual: {
          summary:
            "Cuatro ajustes: Client Store activado, Client Portal activado, el dominio store.acme.dev y correos enviados desde billing@acme.dev.",
          rows: [
            { label: "Client Store", value: "Sí", on: true },
            { label: "Client Portal", value: "Sí", on: true },
            { label: "Dominio", value: "store.acme.dev", on: true },
            { label: "Correos desde", value: "billing@acme.dev", on: true },
          ],
        },
      },
      {
        id: "modes",
        title: "Modo test y modo live, separados.",
        body: "Cada modo tiene su propia raíz, claves, clientes, licencias, webhooks y cuenta de Stripe. Un documento de test nunca se verifica con una clave live, así que un build de producción rechaza las licencias de test sin código extra.",
        visual: {
          summary:
            "Una clave pública de test y una clave pública live. Una licencia de test comprobada contra la clave live es rechazada con mode_mismatch.",
          test: en.product.pillars[2].visual.test,
          live: en.product.pillars[2].visual.live,
          testLabel: "Test",
          liveLabel: "Live",
          check: "licencia de test, clave live",
          result: "mode_mismatch",
          buildLabel: "El build de producción usa",
          licenseLabel: "El cliente pega una",
          verified: "verificada",
          licenseOptions: ["Licencia de test", "Licencia live"],
        },
      },
    ],
  },
  useCases: {
    title: "Hecho para software que corre donde no puedes llegar.",
    lead: "Si tus clientes lo instalan, marquekey puede licenciarlo.",
    items: [
      {
        title: "IA on-prem",
        body: "Modelos y herramientas en el hardware del cliente. Límites por función, metadatos tipados como modelos y regiones permitidos, y uso reportado.",
      },
      {
        title: "Productos open-core",
        body: "Un proyecto Apache con una carpeta enterprise que necesita cobrar. Protege cada función, ofrece una prueba y enlaza a tu tienda.",
      },
      {
        title: "Autoalojado y on-prem",
        body: "Software que tu cliente corre en su propia red, incluso aislada de internet. Activa por archivo o texto pegado y reporta el uso sin conexión.",
      },
      {
        title: "Apps de escritorio, CLIs y plugins",
        body: "Se venden por instalación. Activaciones por dispositivo, límites por licencia y renovación automática.",
      },
      {
        title: "Vendedores con revendedores",
        body: "Socios regionales y MSP, cada uno emitiendo licencias con su propio emisor y marca, con reportes de emisión firmados para las regalías.",
      },
      {
        title: "Venta por contrato",
        body: "Software empresarial sin autoservicio. Sin tienda, con licencias desde el panel o la API y un portal para tus clientes.",
      },
    ],
  },
  format: {
    title: "Un formato de licencia con el que puedes irte.",
    lead: "Un perfil JWT abierto con vectores de prueba y verificadores en varios lenguajes. Las licencias que emites hoy siguen verificándose aunque dejes de usar marquekey.",
    exampleLabel: "Un paquete de licencia, dividido por partes",
    parts: en.format.parts,
    prefix: en.format.prefix,
    decodedLabel: "Decodificado",
    pick: "Elige una parte para decodificarla",
    decoded: en.format.decoded,
    background: en.format.background,
    points: [
      {
        title: "ML-DSA-65 y Ed25519 juntas",
        body: "Un JWS compacto con un encabezado de tres miembros y una firma que solo es válida si ML-DSA-65 y Ed25519 verifican las dos, así que romper una no basta para falsificar una licencia. Cualquier otra cosa en el encabezado se rechaza.",
      },
      {
        title: "Una cadena que tú controlas",
        body: "Tu raíz firma emisores y los emisores firman licencias. Un solo verificador comprueba tanto la configuración simple como la encadenada.",
      },
      {
        title: "Vectores de prueba públicos",
        body: "Válida, vencida, en gracia, de otra raíz, emisor revocado, firma alterada. Todos los verificadores deben coincidir en cada una.",
      },
    ],
    link: "Leer la especificación del formato",
  },
  pricing: {
    title: "Gratis para autoalojar. Paga cuando crezcas.",
    lead: "Community no tiene límites de licencias ni de activaciones. Las ediciones de pago suman lo que aparece al crecer: equipos, revendedores, SSO, alta disponibilidad.",
    editionLabel: "Edición",
    includesLabel: "Qué incluye",
    forLabel: "Para",
    priceLabel: "Precio",
    editions: [
      {
        name: "Community",
        audience: "Todo vendedor",
        includes: "Licencias, activaciones, tienda, portal, marca propia, modo test y live",
        price: "Gratis",
        free: true,
      },
      {
        name: "Custom",
        audience: "Equipos en crecimiento, canales y contratos",
        includes:
          "Todo Community, más environments, auditoría y reportes avanzados, licencias flotantes, varias marcas, revendedores, marcas firmadas, reportes de emisión, SSO, SCIM, medición de uso, alta disponibilidad, KMS, entornos aislados a escala y un SLA",
        price: "Contactar a ventas",
        free: false,
      },
    ],
    noCut:
      "marquekey no se queda con una parte de tus ventas. Tus clientes pagan a través de tu propia cuenta de Stripe.",
    cloud:
      "¿Prefieres no operar el servidor de licencias? marquekey Cloud opera por ti el servidor de licencias, la tienda y el portal, y se cobra por licencias activas.",
  },
  closing: {
    title: "Emite tu primera licencia hoy.",
    selfHosted: {
      title: "Autoalojado",
      body: "Un comando instala el servidor en tu máquina Linux. Todo se compila desde el repositorio open source.",
      command: siteConfig.installCommand,
    },
    cloud: {
      title: "Cloud",
      body: "Nosotros operamos el servidor de licencias, la tienda y el portal; tu software sigue corriendo donde lo corren tus clientes. Empieza gratis en modo test y pasa a live cuando estés listo para cobrar.",
      action: "Crear una cuenta",
      href: localePath("es", siteConfig.cloudRoute),
    },
    keys: en.closing.keys,
    tryPrefix: "¿Solo quieres ver cómo funciona? No necesitas servidor:",
    tryCommand: siteConfig.devCommand,
    copy: "Copiar",
    copied: "Copiado",
  },
};

const ptBR: HomeCopy = {
  seo: {
    title: "marquekey · Venda seu software auto-hospedado como um SaaS",
    description:
      "Licenças assinadas verificadas offline, loja com a sua marca que você liga quando quiser e modo test e live. Licenciamento open source para seu software.",
  },
  softwareApplication: {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: siteConfig.name,
    url: SITE_ORIGIN,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux",
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    description:
      "Licenciamento open source para software que roda na infraestrutura do seu cliente: licenças assinadas que se verificam offline, ativações, modo test e live, e uma loja e um portal com a sua marca.",
  },
  hero: {
    headline: "Venda seu software auto-hospedado como um SaaS.",
    lead: "Defina seus recursos, cole três linhas no seu app e comece a cobrar, com licenças assinadas que funcionam offline e uma loja com a sua marca que você liga só se quiser.",
    primary: "Começar a emitir licenças",
    secondary: "Ler a documentação",
    note: "Open source. Gratuito para hospedar por conta própria, sem limite de licenças nem de ativações. Feito também para produtos de IA que rodam no hardware do seu cliente.",
    keyLabel: "Uma chave. Tudo o que ela libera, assinado.",
    keySummary:
      "Uma chave de licença, mk_lic_live_xTFNNroBG4tqo7UjO9Pn9QeqUR3rcCq2mEDM83sH1I0. Cada parte aponta para o que a licença assinada carrega: modo live, os recursos sso, audit.export e environments, 25 assentos e 3 instâncias, vencimento em 22 de outubro de 2027 com 14 dias de carência e uma assinatura híbrida pós-quântica verificada offline.",
    keyPrefix: en.hero.keyPrefix,
    keyValid: "Licença válida",
    keyGroups: en.hero.keyGroups,
    keyParts: [
      { claim: "mod", value: "live" },
      { claim: "features", value: "sso, audit.export, environments" },
      { claim: "limits", value: "25 assentos, 3 instâncias" },
      { claim: "exp + grace", value: "22 out 2027, +14 dias" },
      { claim: "mldsa65-ed25519", value: "Verificada offline" },
    ],
    aiLabel: "Pergunte ao seu agente de IA",
    aiQuestion: "Por que a Northwind Labs não consegue ativar um servidor novo?",
    aiAnswer: "instance_limit_reached: as 3 ativações estão em uso",
    aiVia: "via marquekey mcp",
    agent: {
      summary:
        "Uma conversa com um agente de IA. O fornecedor pergunta por que a Northwind Labs não consegue ativar um servidor novo. O agente chama a ferramenta MCP do marquekey explain_activation_failure e responde que as 3 ativações da licença estão em uso.",
    },
    marquee: en.hero.marquee,
    typ: en.hero.typ,
    holderLabel: "Emitida para",
    holder: "Fornecedores cujo software roda na infraestrutura dos clientes",
    claims: [
      { key: "features", value: "Os seus, controlados por nome" },
      { key: "exp + grace", value: "Verifica offline, sem ligar para casa" },
      { key: "src", value: "Sua loja, seu domínio" },
      { key: "mod", value: "Test e live, separados" },
    ],
    signatureLabel: "Assinatura híbrida",
    signature: en.hero.signature,
    checking: "Verificando a assinatura",
    verified: "Verificada offline",
    seal: "ASSINADO COM ML-DSA-65 + ED25519 · VERIFICA OFFLINE · ",
  },
  document: {
    summary:
      "Uma licença assinada do Acme Deploy, plano Business, emitida para a Northwind Labs em modo live. Libera SSO, exportação de auditoria e environments para 25 assentos, renova depois de 21 de novembro de 2026 e vence em 22 de outubro de 2027 com 14 dias de carência. O app verifica a assinatura offline com a chave pública embutida.",
    typ: en.document.typ,
    mode: "Live",
    product: en.document.product,
    plan: "Business",
    customerLabel: "Emitida para",
    customer: en.document.customer,
    featuresLabel: "Recursos",
    features: en.document.features,
    fields: [
      { label: "Assentos", value: "25" },
      { label: "Renova depois de", value: "21 nov 2026" },
      { label: "Vence", value: "22 out 2027" },
      { label: "Carência", value: "14 dias" },
    ],
    signatureLabel: "Assinatura híbrida",
    signature: en.document.signature,
    verified: "Verificada offline com a chave pública embutida",
    caption: "O que o seu app guarda depois da primeira ativação",
  },
  how: {
    title: "Três linhas. E você já pode cobrar.",
    leadBefore: "O que acontece entre",
    leadCode: "Marquekey.load()",
    leadAfter: "e a primeira renovação do seu cliente.",
    steps: [
      {
        title: "Defina o que você vende",
        body: "Crie um produto no Store Dashboard e liste os recursos e limites dele como dados. Os planos os agrupam. Nada do seu catálogo mora no nosso código.",
      },
      {
        title: "Cole o snippet",
        body: "O painel entrega o snippet com o id do produto e a chave pública já preenchidos. Seu app carrega a licença e pergunta o que ela libera.",
      },
      {
        title: "Ligue a loja",
        body: "Ative o Client Store com a sua conta do Stripe, ou continue vendendo por contrato e emita licenças pelo painel ou pela API.",
      },
    ],
    codeLabel: "app.ts",
    code: [
      { lines: en.how.code[0].lines, note: "Um único pacote. SDKs para TypeScript e Go." },
      { lines: en.how.code[1].lines, note: "Ativa uma vez e depois verifica o documento assinado na própria máquina." },
      { lines: en.how.code[2].lines, note: "Seus recursos, controlados por nome." },
    ],
    marque:
      "Uma carta de marca era o documento assinado que permitia a um navio navegar e comerciar. Uma licença do marquekey faz o mesmo pelo seu software.",
    voyageSummary:
      "Um navio segue uma rota traçada por três portos, um para cada passo: definir o que você vende, colar o snippet, ligar a loja.",
    ports: ["Definir", "Colar", "Cobrar"],
    initPrefix: "Ou deixe a CLI escrever por você:",
    initCommand: en.how.initCommand,
  },
  product: {
    title: "Licenciamento que continua funcionando no servidor dos outros.",
    lead: "O marquekey está para o licenciamento como o Stripe está para os pagamentos: as peças que todo fornecedor reconstrói, feitas uma vez e open source.",
    pillars: [
      {
        id: "offline",
        title: "Funciona quando o seu servidor não funciona.",
        body: "A instalação do seu cliente mantém o último documento válido até ele vencer, mais a carência. Ela verifica a assinatura localmente, então uma queda do seu lado nunca deixa ninguém bloqueado.",
        visual: {
          summary:
            "Uma linha do tempo de um documento de licença: emitido, renova após 30 dias, vence e depois um período de carência. Um trecho em que o servidor de licenças está fora do ar cai dentro do período válido, e o app continua verificando.",
          issued: "emitida",
          renew: "renewAfter",
          exp: "exp",
          grace: "carência",
          outage: "Seu servidor está fora do ar",
          still: "Continua verificada",
          states: ["Verificada offline", "Servidor fora do ar, continua verificada", "Vencida, rodando na carência"],
          now: "agora",
        },
      },
      {
        id: "whitelabel",
        title: "Sua marca. Não a nossa.",
        body: "Loja, portal, e-mails, domínio e mensagens do SDK levam o seu nome. A loja e o portal são interruptores: ligue só o que você quer que seus clientes vejam.",
        visual: {
          summary:
            "Quatro configurações: Client Store ligado, Client Portal ligado, o domínio store.acme.dev e e-mails enviados de billing@acme.dev.",
          rows: [
            { label: "Client Store", value: "Ligado", on: true },
            { label: "Client Portal", value: "Ligado", on: true },
            { label: "Domínio", value: "store.acme.dev", on: true },
            { label: "E-mails de", value: "billing@acme.dev", on: true },
          ],
        },
      },
      {
        id: "modes",
        title: "Modo test e modo live, separados.",
        body: "Cada modo tem a própria raiz, chaves, clientes, licenças, webhooks e conta do Stripe. Um documento de test nunca se verifica com uma chave live, então um build de produção rejeita licenças de test sem código extra.",
        visual: {
          summary:
            "Uma chave pública de test e uma chave pública live. Uma licença de test conferida com a chave live é rejeitada com mode_mismatch.",
          test: en.product.pillars[2].visual.test,
          live: en.product.pillars[2].visual.live,
          testLabel: "Test",
          liveLabel: "Live",
          check: "licença de test, chave live",
          result: "mode_mismatch",
          buildLabel: "O build de produção usa",
          licenseLabel: "O cliente cola uma",
          verified: "verificada",
          licenseOptions: ["Licença de test", "Licença live"],
        },
      },
    ],
  },
  useCases: {
    title: "Feito para software que roda onde você não alcança.",
    lead: "Se os seus clientes instalam, o marquekey consegue licenciar.",
    items: [
      {
        title: "IA on-prem",
        body: "Modelos e ferramentas no hardware do cliente. Limites por recurso, metadados tipados como modelos e regiões permitidos, e uso reportado.",
      },
      {
        title: "Produtos open-core",
        body: "Um projeto Apache com uma pasta enterprise que precisa cobrar. Controle cada recurso, ofereça um teste e aponte para a sua loja.",
      },
      {
        title: "Auto-hospedado e on-prem",
        body: "Software que o seu cliente roda na própria rede, inclusive isolada da internet. Ative por arquivo ou texto colado e reporte o uso sem conexão.",
      },
      {
        title: "Apps desktop, CLIs e plugins",
        body: "Vendidos por instalação. Ativações por dispositivo, limites por licença e renovação automática.",
      },
      {
        title: "Fornecedores com revendedores",
        body: "Parceiros regionais e MSPs, cada um emitindo licenças com emissor e marca próprios, com relatórios de emissão assinados para os royalties.",
      },
      {
        title: "Vendido por contrato",
        body: "Software corporativo sem autoatendimento. Sem loja, com licenças pelo painel ou pela API e um portal para os seus clientes.",
      },
    ],
  },
  format: {
    title: "Um formato de licença do qual você pode sair quando quiser.",
    lead: "Um perfil JWT aberto, com vetores de teste e verificadores em várias linguagens. As licenças que você emite hoje continuam sendo verificadas mesmo que você pare de usar o marquekey.",
    exampleLabel: "Um pacote de licença, dividido por partes",
    parts: en.format.parts,
    prefix: en.format.prefix,
    decodedLabel: "Decodificado",
    pick: "Escolha uma parte para decodificá-la",
    decoded: en.format.decoded,
    background: en.format.background,
    points: [
      {
        title: "ML-DSA-65 e Ed25519 juntas",
        body: "Um JWS compacto com cabeçalho de três membros e uma assinatura que só vale se ML-DSA-65 e Ed25519 verificarem as duas, então quebrar uma não basta para falsificar uma licença. Qualquer outra coisa no cabeçalho é rejeitada.",
      },
      {
        title: "Uma cadeia que você controla",
        body: "Sua raiz assina emissores e os emissores assinam licenças. Um único verificador confere tanto a configuração simples quanto a encadeada.",
      },
      {
        title: "Vetores de teste públicos",
        body: "Válida, vencida, em carência, de outra raiz, emissor revogado, assinatura adulterada. Todo verificador precisa concordar em todas elas.",
      },
    ],
    link: "Ler a especificação do formato",
  },
  pricing: {
    title: "Gratuito para hospedar. Pague quando crescer.",
    lead: "O Community não tem limite de licenças nem de ativações. As edições pagas adicionam o que aparece quando você cresce: times, revendedores, SSO, alta disponibilidade.",
    editionLabel: "Edição",
    includesLabel: "O que inclui",
    forLabel: "Para",
    priceLabel: "Preço",
    editions: [
      {
        name: "Community",
        audience: "Todo fornecedor",
        includes: "Licenças, ativações, loja, portal, marca própria, modo test e live",
        price: "Grátis",
        free: true,
      },
      {
        name: "Custom",
        audience: "Equipes em crescimento, canais e contratos",
        includes:
          "Tudo do Community, mais environments, auditoria e relatórios avançados, licenças flutuantes, várias marcas, revendedores, marcas assinadas, relatórios de emissão, SSO, SCIM, medição de uso, alta disponibilidade, KMS, ambientes isolados em escala e um SLA",
        price: "Falar com vendas",
        free: false,
      },
    ],
    noCut:
      "O marquekey não fica com nenhuma parte das suas vendas. Seus clientes pagam pela sua própria conta do Stripe.",
    cloud:
      "Prefere não operar o servidor de licenças? O marquekey Cloud opera para você o servidor de licenças, a loja e o portal, cobrado por licenças ativas.",
  },
  closing: {
    title: "Emita sua primeira licença hoje.",
    selfHosted: {
      title: "Auto-hospedado",
      body: "Um comando instala o servidor na sua máquina Linux. Tudo é compilado a partir do repositório open source.",
      command: siteConfig.installCommand,
    },
    cloud: {
      title: "Cloud",
      body: "Nós operamos o servidor de licenças, a loja e o portal; seu software continua rodando onde seus clientes o executam. Comece de graça no modo test e passe para live quando estiver pronto para cobrar.",
      action: "Criar uma conta",
      href: localePath("pt-BR", siteConfig.cloudRoute),
    },
    keys: en.closing.keys,
    tryPrefix: "Só quer ver funcionando? Não precisa de servidor:",
    tryCommand: siteConfig.devCommand,
    copy: "Copiar",
    copied: "Copiado",
  },
};

export const homeCopy: LocalizedCopy<HomeCopy> = { en, es, "pt-BR": ptBR };

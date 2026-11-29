import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  seo: {
    title: "The Marquekey License Format",
    description:
      "An open JWT profile for signed licenses, with test vectors and reference verifiers. Verify one in your browser, with no network.",
  },
  title: "A license format you can leave with.",
  lead: "The Marquekey License Format is an open JWT profile with test vectors and verifiers in more than one language.",
  how: {
    title: "How a license is signed",
    lead: "A license is a profile of JWT over compact JWS, signed with ML-DSA-65 and Ed25519 together (`mldsa65-ed25519`), so forging a license takes breaking both, quantum computer included. Three documents form a chain that your app checks with one public key.",
    steps: [
      {
        name: "Root",
        body: "Each product has a root key per mode. Your app embeds its public key. The private key never leaves your custody.",
      },
      {
        name: "Issuer certificate",
        body: "The root signs a certificate for an issuer, with the capabilities and ceilings that issuer may use and its own dates.",
      },
      {
        name: "License",
        body: "The issuer signs the license: the product, the mode, the instance it is bound to, its features, limits, expiry and grace period.",
      },
    ],
    bundle:
      "The three travel together as one bundle, a text that starts with mkb1. Verifying it needs the public key of the product and a clock, not a network.",
  },
  why: {
    title: "Why an open format protects you",
    items: [
      "Your customer can inspect how their license is verified, offline and without calling you.",
      "Anyone can write a verifier in another language and check it against the same vectors.",
      "Changing your license server does not force you to change your product, because the format belongs to nobody's server.",
    ],
  },
  playground: {
    title: "Verify a license in your browser",
    lead: "Pick a public test vector. The reference verifier runs here, with the date and the root of the vector. Nothing leaves your browser.",
    choose: "Test vector",
    run: "Verify",
    choices: {
      valid: "A valid license",
      grace: "A license in its grace period",
      expired: "An expired license, outside grace",
      otherRoot: "A license from another root",
      otherProduct: "A license for another product",
      issuerRevoked: "A license whose issuer was revoked",
      alteredSignature: "A license with an altered signature",
    },
    result: "Result",
    reason: "Reason",
    code: "Error code",
    features: "Features",
    limits: "Limits",
    plan: "Plan",
    expires: "Expires",
    graceUntil: "Grace until",
    verifiedAt: "Verified at",
    none: "None",
    certificate: "Decoded certificate",
    license: "Decoded license",
    waiting: "Pick a vector and press Verify.",
    failed: "The verifier could not run in this browser.",
    noScript: "The playground needs JavaScript. The vectors and the specification are in the docs.",
    privacy: "No bundle you paste is accepted in v1, and no request is made while you verify.",
  },
  licenses: {
    title: "Licenses of the format",
    items: [
      { name: "Specification", license: "CC BY 4.0" },
      { name: "Test vectors", license: "CC0 1.0" },
      { name: "Reference verifiers and conformance runners, in TypeScript and Go", license: "Apache 2.0" },
    ],
    note: "Anyone can implement the format without asking.",
  },
  links: {
    title: "Go further",
    spec: "Read the specification",
    vectors: "Download the test vectors",
    conformance: "Run marquekey conformance on your verifier",
  },
} as const;

export type FormatCopy = Widen<typeof en>;

const es: FormatCopy = {
  seo: {
    title: "El Marquekey License Format",
    description:
      "Un perfil abierto de JWT para licencias firmadas, con test vectors y verificadores de referencia. Verifica una en tu navegador, sin red.",
  },
  title: "Un formato de licencias del que te puedes llevar.",
  lead: "El Marquekey License Format es un perfil abierto de JWT con test vectors y verificadores en más de un lenguaje.",
  how: {
    title: "Cómo se firma una licencia",
    lead: "Una licencia es un perfil de JWT sobre JWS compacto, firmado con ML-DSA-65 y Ed25519 a la vez (`mldsa65-ed25519`), así que falsificar una licencia exige romper las dos, computador cuántico incluido. Tres documentos forman una cadena que tu app comprueba con una sola clave pública.",
    steps: [
      {
        name: "Raíz",
        body: "Cada producto tiene una clave raíz por modo. Tu app embebe su clave pública. La clave privada nunca sale de tu custodia.",
      },
      {
        name: "Certificado de issuer",
        body: "La raíz firma un certificado para un issuer, con las capabilities y los techos que ese issuer puede usar y sus propias fechas.",
      },
      {
        name: "Licencia",
        body: "El issuer firma la licencia: el producto, el modo, la instancia a la que está atada, sus features, límites, vencimiento y período de gracia.",
      },
    ],
    bundle:
      "Los tres viajan juntos como un bundle, un texto que empieza con mkb1. Verificarlo necesita la clave pública del producto y un reloj, no una red.",
  },
  why: {
    title: "Por qué un formato abierto te protege",
    items: [
      "Tu cliente puede inspeccionar cómo se verifica su licencia, sin conexión y sin llamarte.",
      "Cualquiera puede escribir un verificador en otro lenguaje y comprobarlo con los mismos vectores.",
      "Cambiar de servidor de licencias no te obliga a cambiar tu producto, porque el formato no es de ningún servidor.",
    ],
  },
  playground: {
    title: "Verifica una licencia en tu navegador",
    lead: "Elige un test vector público. El verificador de referencia corre aquí, con la fecha y la raíz del vector. Nada sale de tu navegador.",
    choose: "Test vector",
    run: "Verificar",
    choices: {
      valid: "Una licencia válida",
      grace: "Una licencia en su período de gracia",
      expired: "Una licencia vencida, fuera de la gracia",
      otherRoot: "Una licencia de otra raíz",
      otherProduct: "Una licencia de otro producto",
      issuerRevoked: "Una licencia cuyo issuer fue revocado",
      alteredSignature: "Una licencia con la firma alterada",
    },
    result: "Resultado",
    reason: "Motivo",
    code: "Código de error",
    features: "Features",
    limits: "Límites",
    plan: "Plan",
    expires: "Vence",
    graceUntil: "Gracia hasta",
    verifiedAt: "Verificada en",
    none: "Ninguno",
    certificate: "Certificado decodificado",
    license: "Licencia decodificada",
    waiting: "Elige un vector y pulsa Verificar.",
    failed: "El verificador no pudo correr en este navegador.",
    noScript: "El playground necesita JavaScript. Los vectores y la especificación están en las docs.",
    privacy: "En la v1 no se aceptan bundles pegados por ti, y no se hace ninguna petición mientras verificas.",
  },
  licenses: {
    title: "Licencias del formato",
    items: [
      { name: "Especificación", license: "CC BY 4.0" },
      { name: "Test vectors", license: "CC0 1.0" },
      { name: "Verificadores de referencia y runners de conformidad, en TypeScript y Go", license: "Apache 2.0" },
    ],
    note: "Cualquiera puede implementar el formato sin pedir permiso.",
  },
  links: {
    title: "Sigue leyendo",
    spec: "Leer la especificación",
    vectors: "Descargar los test vectors",
    conformance: "Ejecutar marquekey conformance en tu verificador",
  },
};

const ptBR: FormatCopy = {
  seo: {
    title: "O Marquekey License Format",
    description:
      "Um perfil aberto de JWT para licenças assinadas, com test vectors e verificadores de referência. Verifique uma no navegador, sem rede.",
  },
  title: "Um formato de licenças com o qual você pode sair.",
  lead: "O Marquekey License Format é um perfil aberto de JWT com test vectors e verificadores em mais de uma linguagem.",
  how: {
    title: "Como uma licença é assinada",
    lead: "Uma licença é um perfil de JWT sobre JWS compacto, assinado com ML-DSA-65 e Ed25519 ao mesmo tempo (`mldsa65-ed25519`), então falsificar uma licença exige quebrar as duas, computador quântico incluído. Três documentos formam uma cadeia que seu app confere com uma única chave pública.",
    steps: [
      {
        name: "Raiz",
        body: "Cada produto tem uma chave raiz por modo. Seu app embute a chave pública. A chave privada nunca sai da sua custódia.",
      },
      {
        name: "Certificado de issuer",
        body: "A raiz assina um certificado para um issuer, com as capabilities e os tetos que esse issuer pode usar e suas próprias datas.",
      },
      {
        name: "Licença",
        body: "O issuer assina a licença: o produto, o modo, a instância a que está atada, suas features, limites, vencimento e período de carência.",
      },
    ],
    bundle:
      "Os três viajam juntos como um bundle, um texto que começa com mkb1. Verificá-lo exige a chave pública do produto e um relógio, não uma rede.",
  },
  why: {
    title: "Por que um formato aberto protege você",
    items: [
      "Seu cliente pode inspecionar como a licença dele é verificada, offline e sem ligar para você.",
      "Qualquer pessoa pode escrever um verificador em outra linguagem e conferi-lo com os mesmos vetores.",
      "Trocar de servidor de licenças não obriga você a trocar seu produto, porque o formato não pertence a nenhum servidor.",
    ],
  },
  playground: {
    title: "Verifique uma licença no navegador",
    lead: "Escolha um test vector público. O verificador de referência roda aqui, com a data e a raiz do vetor. Nada sai do seu navegador.",
    choose: "Test vector",
    run: "Verificar",
    choices: {
      valid: "Uma licença válida",
      grace: "Uma licença no período de carência",
      expired: "Uma licença vencida, fora da carência",
      otherRoot: "Uma licença de outra raiz",
      otherProduct: "Uma licença de outro produto",
      issuerRevoked: "Uma licença cujo issuer foi revogado",
      alteredSignature: "Uma licença com a assinatura alterada",
    },
    result: "Resultado",
    reason: "Motivo",
    code: "Código de erro",
    features: "Features",
    limits: "Limites",
    plan: "Plano",
    expires: "Vence",
    graceUntil: "Carência até",
    verifiedAt: "Verificada em",
    none: "Nenhum",
    certificate: "Certificado decodificado",
    license: "Licença decodificada",
    waiting: "Escolha um vetor e pressione Verificar.",
    failed: "O verificador não conseguiu rodar neste navegador.",
    noScript: "O playground precisa de JavaScript. Os vetores e a especificação estão nas docs.",
    privacy: "Na v1 não se aceitam bundles colados por você, e nenhuma requisição é feita enquanto você verifica.",
  },
  licenses: {
    title: "Licenças do formato",
    items: [
      { name: "Especificação", license: "CC BY 4.0" },
      { name: "Test vectors", license: "CC0 1.0" },
      { name: "Verificadores de referência e runners de conformidade, em TypeScript e Go", license: "Apache 2.0" },
    ],
    note: "Qualquer pessoa pode implementar o formato sem pedir permissão.",
  },
  links: {
    title: "Continue lendo",
    spec: "Ler a especificação",
    vectors: "Baixar os test vectors",
    conformance: "Rodar marquekey conformance no seu verificador",
  },
};

export const formatCopy: LocalizedCopy<FormatCopy> = { en, es, "pt-BR": ptBR };

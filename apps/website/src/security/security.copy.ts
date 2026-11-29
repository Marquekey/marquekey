import type { LocalizedCopy } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const repoSecurity = `${siteConfig.repoUrl}/blob/main/SECURITY.md`;

const en: ArticleCopy = {
  seo: {
    title: "Security · marquekey",
    description:
      "How marquekey keeps licenses safe: keys, roots, test and live separation, internal security rounds and how to report a vulnerability.",
  },
  title: "Security lives in the keys, not in hiding the code.",
  lead: "Nobody can make a license your app accepts without the private key of your issuer, and nobody can make an issuer without your root. That is why the code can be open.",
  sections: [
    {
      id: "trust",
      title: "The trust model",
      cards: [
        {
          name: "One root per product and mode",
          body: "Test and live have different roots. Keys are never reused between products or between modes.",
        },
        {
          name: "Issuer keys stay sealed",
          body: "The private key of an issuer is encrypted with a key encryption key (KEK) and is never returned by the API.",
        },
        { name: "Shown once", body: "License keys and API keys are stored as hashes and shown a single time." },
        {
          name: "One identity per instance",
          body: "Each instance has its own hybrid ML-DSA-65 and Ed25519 key pair. The license key is used once to activate it, and the IP address is never the identity.",
        },
        {
          name: "Write-only secrets",
          body: "The server does not start when its secrets are missing, and the API never reads them back.",
        },
        {
          name: "Every change is an event",
          body: "Each change to a license is an auditable event, written in the same transaction as the change.",
        },
      ],
    },
    {
      id: "post-quantum",
      title: "Licenses a quantum computer cannot forge",
      paragraphs: [
        "Every license, certificate, revocation list and request is signed with ML-DSA-65 and Ed25519 together, and it is valid only when both verify. Breaking one algorithm is not enough to forge a license.",
        "Backups and cloud exports are encrypted with hybrid age (ML-KEM-768 and X25519), and the TLS of the installer offers X25519MLKEM768 first. Some things depend on third parties and are not post-quantum yet, such as Sigstore release signatures and public TLS certificates. The page lists each one.",
      ],
      links: [{ label: "What protects what, and the limits", href: `${siteConfig.docsUrl}/security/post-quantum` }],
    },
    {
      id: "test-live",
      title: "Test and live are separate",
      paragraphs: [
        "Each mode has its own keys, customers, licenses, webhooks and Stripe account. A test license never verifies against a live public key.",
      ],
    },
    {
      id: "open-code",
      title: "Why the code can be open",
      paragraphs: [
        "A fork of the server signs only with its own keys, and no product accepts those, because each product embeds its own public key.",
        "What opening the code changes is that anyone can read it looking for bugs. That is why it goes through internal security rounds before each release.",
      ],
    },
    {
      id: "rounds",
      title: "Internal security rounds",
      lead: "marquekey has not had an external audit.",
      paragraphs: [
        "Quality and security rounds are run internally, with AI agents, over the code, the API and the SDKs. A summary of each round with its scope, date and the number of findings by severity is published here.",
        "The details of fixed findings are published 90 days after the release that fixes them.",
      ],
      items: [
        "Close of phase 3, 2 November 2026: 22 areas. Found 4 critical, 25 high, 49 medium and 140 low.",
        "Close of phase 5, 5 November 2026: 21 areas. Found 0 critical, 8 high, 24 medium and 47 low.",
        "Close of phase 7, 8 November 2026: 22 areas. Found 3 critical, 28 high, 51 medium and 73 low.",
        "Before the release, 19 November 2026: 27 areas, with tenant isolation tested on every feature, 30 minutes of fuzzing and a load of 10,000 instances. Found 2 critical, 34 high, 70 medium and 172 low.",
        "Every round closed with no critical or high finding open.",
      ],
    },
    {
      id: "report",
      title: "Report a vulnerability",
      items: [
        `Write to ${siteConfig.securityEmail} or use the private vulnerability report of the GitHub repository. Do not open a public issue.`,
        "We answer within 72 hours with a confirmation and a first analysis.",
        "We publish the advisory and the fix within 90 days of the report, or sooner if the fix is out.",
        "We credit you in the advisory if you want. There is no cash reward for reports for now.",
      ],
      links: [{ label: "SECURITY.md", href: repoSecurity }],
    },
    {
      id: "not",
      title: "What marquekey does not do",
      items: [
        "It does not protect your binary from cracking or obfuscate your code. The SDK verifies licenses. What it gives you is that nobody can issue a license your build accepts without the private key of your issuer.",
        "It does not send information about your use to anyone. The server has no telemetry and this site has no analytics.",
      ],
    },
  ],
  cta: {
    title: "Found something?",
    body: `Write to ${siteConfig.securityEmail}.`,
    primary: { label: "Email security", href: `mailto:${siteConfig.securityEmail}` },
  },
};

const es: ArticleCopy = {
  seo: {
    title: "Seguridad · marquekey",
    description:
      "Cómo marquekey cuida las licencias: claves, raíces, test y live separados, rondas internas de seguridad y cómo reportar una vulnerabilidad.",
  },
  title: "La seguridad está en las claves, no en esconder el código.",
  lead: "Nadie puede fabricar una licencia que tu app acepte sin la clave privada de tu issuer, ni un issuer sin tu raíz. Por eso el código puede ser abierto.",
  sections: [
    {
      id: "trust",
      title: "El modelo de confianza",
      cards: [
        {
          name: "Una raíz por producto y modo",
          body: "Test y live tienen raíces distintas. Las claves nunca se reutilizan entre productos ni entre modos.",
        },
        {
          name: "Las claves de issuer quedan selladas",
          body: "La clave privada de un issuer se cifra con una clave de cifrado (KEK) y la API nunca la devuelve.",
        },
        {
          name: "Se muestran una vez",
          body: "Las license keys y las API keys se guardan como hash y se muestran una sola vez.",
        },
        {
          name: "Una identidad por instancia",
          body: "Cada instancia tiene su propio par de claves híbrido ML-DSA-65 y Ed25519. La license key se usa una vez para activarla, y la IP nunca es la identidad.",
        },
        {
          name: "Secretos de solo escritura",
          body: "El servidor no arranca si le faltan sus secretos, y la API nunca los lee de vuelta.",
        },
        {
          name: "Todo cambio es un evento",
          body: "Cada cambio de una licencia es un evento auditable, escrito en la misma transacción que el cambio.",
        },
      ],
    },
    {
      id: "post-quantum",
      title: "Licencias que un computador cuántico no puede falsificar",
      paragraphs: [
        "Cada licencia, certificado, lista de revocación y solicitud se firma con ML-DSA-65 y Ed25519 a la vez, y solo es válida si las dos verifican. Romper un algoritmo no basta para falsificar una licencia.",
        "Los backups y las exportaciones de la nube se cifran con age híbrido (ML-KEM-768 y X25519), y el TLS del instalador ofrece X25519MLKEM768 primero. Algunas cosas dependen de terceros y todavía no son poscuánticas, como las firmas de releases de Sigstore y los certificados TLS públicos. La página las lista una por una.",
      ],
      links: [{ label: "Qué protege qué, y los límites", href: `${siteConfig.docsUrl}/security/post-quantum` }],
    },
    {
      id: "test-live",
      title: "Test y live están separados",
      paragraphs: [
        "Cada modo tiene sus propias claves, clientes, licencias, webhooks y cuenta de Stripe. Una licencia de test nunca verifica con una clave pública live.",
      ],
    },
    {
      id: "open-code",
      title: "Por qué el código puede ser abierto",
      paragraphs: [
        "Un fork del servidor firma solo con sus propias claves, y ningún producto las acepta, porque cada producto embebe su propia clave pública.",
        "Lo que cambia al abrir el código es que cualquiera puede leerlo buscando bugs. Por eso pasa por rondas internas de seguridad antes de cada release.",
      ],
    },
    {
      id: "rounds",
      title: "Rondas internas de seguridad",
      lead: "marquekey no tuvo una auditoría externa.",
      paragraphs: [
        "Las rondas de calidad y seguridad se hacen internamente, con agentes de AI, sobre el código, la API y los SDKs. Aquí se publica un resumen de cada ronda con su alcance, su fecha y la cantidad de hallazgos por severidad.",
        "Los detalles de los hallazgos corregidos se publican 90 días después del release que los corrige.",
      ],
      items: [
        "Cierre de la fase 3, 2 de noviembre de 2026: 22 áreas. Se encontraron 4 critical, 25 high, 49 medium y 140 low.",
        "Cierre de la fase 5, 5 de noviembre de 2026: 21 áreas. Se encontraron 0 critical, 8 high, 24 medium y 47 low.",
        "Cierre de la fase 7, 8 de noviembre de 2026: 22 áreas. Se encontraron 3 critical, 28 high, 51 medium y 73 low.",
        "Antes del release, 19 de noviembre de 2026: 27 áreas, con el aislamiento entre vendors probado en todas las features, 30 minutos de fuzzing y una carga de 10.000 instancias. Se encontraron 2 critical, 34 high, 70 medium y 172 low.",
        "Todas las rondas cerraron sin ningún hallazgo critical ni high abierto.",
      ],
    },
    {
      id: "report",
      title: "Reporta una vulnerabilidad",
      items: [
        `Escribe a ${siteConfig.securityEmail} o usa el reporte privado de vulnerabilidades del repositorio de GitHub. No abras un issue público.`,
        "Respondemos en 72 horas con una confirmación y un primer análisis.",
        "Publicamos el aviso y la corrección dentro de los 90 días del reporte, o antes si la corrección ya salió.",
        "Te damos crédito en el aviso si quieres. Por ahora no hay recompensa económica por reportes.",
      ],
      links: [{ label: "SECURITY.md", href: repoSecurity }],
    },
    {
      id: "not",
      title: "Lo que marquekey no hace",
      items: [
        "No protege tu binario de un crackeo ni ofusca tu código. El SDK verifica licencias. Lo que te da es que nadie pueda emitir una licencia que tu build acepte sin la clave privada de tu issuer.",
        "No envía información sobre tu uso a nadie. El servidor no tiene telemetría y este sitio no tiene analítica.",
      ],
    },
  ],
  cta: {
    title: "¿Encontraste algo?",
    body: `Escribe a ${siteConfig.securityEmail}.`,
    primary: { label: "Escribir a seguridad", href: `mailto:${siteConfig.securityEmail}` },
  },
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Segurança · marquekey",
    description:
      "Como o marquekey protege as licenças: chaves, raízes, test e live separados, rodadas internas de segurança e como reportar uma vulnerabilidade.",
  },
  title: "A segurança está nas chaves, não em esconder o código.",
  lead: "Ninguém consegue fabricar uma licença que seu app aceite sem a chave privada do seu issuer, nem um issuer sem a sua raiz. Por isso o código pode ser aberto.",
  sections: [
    {
      id: "trust",
      title: "O modelo de confiança",
      cards: [
        {
          name: "Uma raiz por produto e modo",
          body: "Test e live têm raízes diferentes. As chaves nunca são reaproveitadas entre produtos nem entre modos.",
        },
        {
          name: "As chaves de issuer ficam seladas",
          body: "A chave privada de um issuer é cifrada com uma chave de cifragem (KEK) e a API nunca a devolve.",
        },
        {
          name: "Mostradas uma vez",
          body: "License keys e API keys são guardadas como hash e mostradas uma única vez.",
        },
        {
          name: "Uma identidade por instância",
          body: "Cada instância tem seu próprio par de chaves híbrido ML-DSA-65 e Ed25519. A license key é usada uma vez para ativá-la, e o IP nunca é a identidade.",
        },
        {
          name: "Segredos só de escrita",
          body: "O servidor não inicia se faltarem seus segredos, e a API nunca os lê de volta.",
        },
        {
          name: "Toda mudança é um evento",
          body: "Cada mudança de uma licença é um evento auditável, escrito na mesma transação da mudança.",
        },
      ],
    },
    {
      id: "post-quantum",
      title: "Licenças que um computador quântico não consegue falsificar",
      paragraphs: [
        "Cada licença, certificado, lista de revogação e solicitação é assinada com ML-DSA-65 e Ed25519 ao mesmo tempo, e só vale se as duas verificarem. Quebrar um algoritmo não basta para falsificar uma licença.",
        "Os backups e as exportações da nuvem são cifrados com age híbrido (ML-KEM-768 e X25519), e o TLS do instalador oferece X25519MLKEM768 primeiro. Algumas coisas dependem de terceiros e ainda não são pós-quânticas, como as assinaturas de releases do Sigstore e os certificados TLS públicos. A página lista cada uma.",
      ],
      links: [{ label: "O que protege o quê, e os limites", href: `${siteConfig.docsUrl}/security/post-quantum` }],
    },
    {
      id: "test-live",
      title: "Test e live são separados",
      paragraphs: [
        "Cada modo tem suas próprias chaves, clientes, licenças, webhooks e conta Stripe. Uma licença de test nunca verifica com uma chave pública live.",
      ],
    },
    {
      id: "open-code",
      title: "Por que o código pode ser aberto",
      paragraphs: [
        "Um fork do servidor assina só com as próprias chaves, e nenhum produto as aceita, porque cada produto embute a sua própria chave pública.",
        "O que muda ao abrir o código é que qualquer pessoa pode lê-lo procurando bugs. Por isso ele passa por rodadas internas de segurança antes de cada release.",
      ],
    },
    {
      id: "rounds",
      title: "Rodadas internas de segurança",
      lead: "O marquekey não teve uma auditoria externa.",
      paragraphs: [
        "As rodadas de qualidade e segurança são feitas internamente, com agentes de AI, sobre o código, a API e os SDKs. Aqui se publica um resumo de cada rodada com seu escopo, sua data e a quantidade de achados por severidade.",
        "Os detalhes dos achados corrigidos são publicados 90 dias depois do release que os corrige.",
      ],
      items: [
        "Fechamento da fase 3, 2 de novembro de 2026: 22 áreas. Foram encontrados 4 critical, 25 high, 49 medium e 140 low.",
        "Fechamento da fase 5, 5 de novembro de 2026: 21 áreas. Foram encontrados 0 critical, 8 high, 24 medium e 47 low.",
        "Fechamento da fase 7, 8 de novembro de 2026: 22 áreas. Foram encontrados 3 critical, 28 high, 51 medium e 73 low.",
        "Antes do release, 19 de novembro de 2026: 27 áreas, com o isolamento entre vendors testado em todas as features, 30 minutos de fuzzing e uma carga de 10.000 instâncias. Foram encontrados 2 critical, 34 high, 70 medium e 172 low.",
        "Todas as rodadas fecharam sem nenhum achado critical ou high aberto.",
      ],
    },
    {
      id: "report",
      title: "Reporte uma vulnerabilidade",
      items: [
        `Escreva para ${siteConfig.securityEmail} ou use o reporte privado de vulnerabilidades do repositório do GitHub. Não abra uma issue pública.`,
        "Respondemos em 72 horas com uma confirmação e uma primeira análise.",
        "Publicamos o aviso e a correção em até 90 dias do reporte, ou antes se a correção já saiu.",
        "Damos crédito no aviso se você quiser. Por enquanto não há recompensa financeira por reportes.",
      ],
      links: [{ label: "SECURITY.md", href: repoSecurity }],
    },
    {
      id: "not",
      title: "O que o marquekey não faz",
      items: [
        "Não protege seu binário contra crack nem ofusca seu código. O SDK verifica licenças. O que ele dá a você é que ninguém consiga emitir uma licença que seu build aceite sem a chave privada do seu issuer.",
        "Não envia informações sobre o seu uso a ninguém. O servidor não tem telemetria e este site não tem analytics.",
      ],
    },
  ],
  cta: {
    title: "Achou algo?",
    body: `Escreva para ${siteConfig.securityEmail}.`,
    primary: { label: "Escrever para segurança", href: `mailto:${siteConfig.securityEmail}` },
  },
};

export const securityCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

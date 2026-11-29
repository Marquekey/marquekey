import type { LocalizedCopy } from "../infra/i18n.ts";
import { siteConfig } from "../infra/site.config.ts";
import type { ArticleCopy } from "../layout/layout.article.ts";

const sdk = `import { Marquekey } from "@marquekey/sdk";

const license = await Marquekey.load({ product: "prod_...", publicKey: "mk_pub_live_..." });
if (license.has("sso")) enableSso();`;

const activate = `await license.activate(process.env.LICENSE_KEY);`;

const en: ArticleCopy = {
  seo: {
    title: "How it works · marquekey",
    description:
      "Follow a license from the features you define to your customer's first renewal: activation, offline verification, refresh and server outages.",
  },
  title: "Three lines. Then you can charge.",
  lead: "What happens between Marquekey.load() and your customer's first renewal.",
  sections: [
    {
      id: "define",
      title: "1. You define features and limits",
      paragraphs: [
        "In the Store Dashboard you create a product and define its features and limits, for example the feature sso and the limit seats. Then you put a few lines in your app.",
      ],
      code: sdk,
    },
    {
      id: "activate",
      title: "2. The instance activates",
      paragraphs: [
        "Each instance of your app generates its own hybrid ML-DSA-65 and Ed25519 key pair. Your customer pastes a license key, and the instance uses it once to activate with the server. The server answers with a signed bundle.",
      ],
      code: activate,
    },
    {
      id: "verify",
      title: "3. It verifies offline",
      paragraphs: [
        "The SDK verifies the bundle on the customer machine with the public key embedded in your app. Verifying needs no network, and a license for another product, another mode or another root does not verify.",
      ],
    },
    {
      id: "document",
      title: "4. What the signed license says",
      paragraphs: [
        "This is the decoded license of a public test vector. It names the product, the mode, the instance it is bound to, its dates, its grace period, its features and its limits.",
      ],
    },
    {
      id: "refresh",
      title: "5. It refreshes before it expires",
      paragraphs: [
        "The SDK refreshes the document in the background before it expires. The server is only needed to activate, to refresh and to report usage.",
      ],
    },
    {
      id: "outage",
      title: "6. Your server goes down, and your customer keeps working",
      paragraphs: [
        "If the server is unreachable when the document expires, the license moves to a grace period instead of stopping. Your customer keeps the last good document until it expires, plus the grace.",
        "A machine that can never reach the network activates and renews with a file or pasted text that someone carries back and forth.",
      ],
    },
  ],
  cta: {
    title: "Try it on your machine.",
    body: "Run a local license server with one command and sign licenses with no account.",
    primary: { label: "Read the quickstart", href: siteConfig.quickstartUrl },
    secondary: { label: "Install marquekey", href: "/install" },
  },
};

const es: ArticleCopy = {
  seo: {
    title: "Cómo funciona · marquekey",
    description:
      "Sigue una licencia desde las features que defines hasta la primera renovación de tu cliente: activación, verificación offline, refresh y caídas.",
  },
  title: "Tres líneas. Después puedes cobrar.",
  lead: "Lo que pasa entre Marquekey.load() y la primera renovación de tu cliente.",
  sections: [
    {
      id: "define",
      title: "1. Defines features y límites",
      paragraphs: [
        "En el Store Dashboard creas un producto y defines sus features y límites, por ejemplo la feature sso y el límite seats. Después pegas unas líneas en tu app.",
      ],
      code: sdk,
    },
    {
      id: "activate",
      title: "2. La instancia se activa",
      paragraphs: [
        "Cada instancia de tu app genera su propio par de claves híbrido ML-DSA-65 y Ed25519. Tu cliente pega una license key, y la instancia la usa una vez para activarse con el servidor. El servidor responde con un bundle firmado.",
      ],
      code: activate,
    },
    {
      id: "verify",
      title: "3. Verifica offline",
      paragraphs: [
        "El SDK verifica el bundle en la máquina del cliente con la clave pública embebida en tu app. Verificar no necesita red, y una licencia de otro producto, otro modo u otra raíz no verifica.",
      ],
    },
    {
      id: "document",
      title: "4. Lo que dice la licencia firmada",
      paragraphs: [
        "Esta es la licencia decodificada de un test vector público. Nombra el producto, el modo, la instancia a la que está atada, sus fechas, su período de gracia, sus features y sus límites.",
      ],
    },
    {
      id: "refresh",
      title: "5. Se refresca antes de vencer",
      paragraphs: [
        "El SDK refresca el documento en segundo plano antes de que venza. El servidor solo hace falta para activar, refrescar y reportar uso.",
      ],
    },
    {
      id: "outage",
      title: "6. Tu servidor cae, y tu cliente sigue trabajando",
      paragraphs: [
        "Si el servidor no responde cuando vence el documento, la licencia pasa a un período de gracia en vez de detenerse. Tu cliente conserva el último documento bueno hasta que vence, más la gracia.",
        "Una máquina que nunca llega a la red activa y renueva con un archivo o un texto pegado que alguien lleva y trae.",
      ],
    },
  ],
  cta: {
    title: "Pruébalo en tu máquina.",
    body: "Corre un servidor de licencias local con un comando y firma licencias sin cuenta.",
    primary: { label: "Leer el inicio rápido", href: siteConfig.quickstartUrl },
    secondary: { label: "Instalar marquekey", href: "/es/install" },
  },
};

const ptBR: ArticleCopy = {
  seo: {
    title: "Como funciona · marquekey",
    description:
      "Acompanhe uma licença das features que você define até a primeira renovação do cliente: ativação, verificação offline, refresh e quedas.",
  },
  title: "Três linhas. Depois você pode cobrar.",
  lead: "O que acontece entre Marquekey.load() e a primeira renovação do seu cliente.",
  sections: [
    {
      id: "define",
      title: "1. Você define features e limites",
      paragraphs: [
        "No Store Dashboard você cria um produto e define suas features e limites, por exemplo a feature sso e o limite seats. Depois cola algumas linhas no seu app.",
      ],
      code: sdk,
    },
    {
      id: "activate",
      title: "2. A instância se ativa",
      paragraphs: [
        "Cada instância do seu app gera o próprio par de chaves híbrido ML-DSA-65 e Ed25519. Seu cliente cola uma license key, e a instância a usa uma vez para se ativar com o servidor. O servidor responde com um bundle assinado.",
      ],
      code: activate,
    },
    {
      id: "verify",
      title: "3. Verifica offline",
      paragraphs: [
        "O SDK verifica o bundle na máquina do cliente com a chave pública embutida no seu app. Verificar não precisa de rede, e uma licença de outro produto, outro modo ou outra raiz não verifica.",
      ],
    },
    {
      id: "document",
      title: "4. O que diz a licença assinada",
      paragraphs: [
        "Esta é a licença decodificada de um test vector público. Ela nomeia o produto, o modo, a instância a que está atada, suas datas, seu período de carência, suas features e seus limites.",
      ],
    },
    {
      id: "refresh",
      title: "5. Atualiza antes de vencer",
      paragraphs: [
        "O SDK atualiza o documento em segundo plano antes de ele vencer. O servidor só é necessário para ativar, atualizar e reportar uso.",
      ],
    },
    {
      id: "outage",
      title: "6. Seu servidor cai, e seu cliente continua trabalhando",
      paragraphs: [
        "Se o servidor não responder quando o documento vence, a licença passa a um período de carência em vez de parar. Seu cliente mantém o último documento bom até ele vencer, mais a carência.",
        "Uma máquina que nunca alcança a rede ativa e renova com um arquivo ou um texto colado que alguém leva e traz.",
      ],
    },
  ],
  cta: {
    title: "Teste na sua máquina.",
    body: "Rode um servidor de licenças local com um comando e assine licenças sem conta.",
    primary: { label: "Ler o início rápido", href: siteConfig.quickstartUrl },
    secondary: { label: "Instalar o marquekey", href: "/pt-br/install" },
  },
};

export const howItWorksCopy: LocalizedCopy<ArticleCopy> = { en, es, "pt-BR": ptBR };

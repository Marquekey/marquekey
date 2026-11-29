import type { LocalizedCopy } from "../infra/i18n.ts";
import type { UseCaseSlug } from "./use-cases.data.ts";

export type UseCaseCopy = { name: string; seoTitle: string; description: string; lead: string; body: string };

export type UseCasesCopy = {
  seo: { title: string; description: string };
  title: string;
  lead: string;
  open: string;
  featuresTitle: string;
  back: string;
  cta: { title: string; body: string; primary: string; secondary: string };
  cases: Record<UseCaseSlug, UseCaseCopy>;
};

const en: UseCasesCopy = {
  seo: {
    title: "Use cases · marquekey",
    description:
      "How vendors of open-core, on-prem, desktop, AI, reseller and contract-sold software use marquekey to license what runs on their customers' infrastructure.",
  },
  title: "For software that runs on your customer's infrastructure.",
  lead: "Six ways vendors use marquekey. Each one starts from the same three lines in your app.",
  open: "Read the use case",
  featuresTitle: "What helps here",
  back: "All use cases",
  cta: {
    title: "Which one is yours?",
    body: "Install marquekey or tell us what you sell.",
    primary: "Install marquekey",
    secondary: "Contact sales",
  },
  cases: {
    "open-core": {
      name: "Open-core products",
      seoTitle: "Licensing for open-core products",
      description:
        "Charge for the enterprise folders of an open-core product: a three-line SDK, a gate per feature with an upgrade link, trials and a ready store.",
      lead: "You have an open source product with enterprise folders and need to charge for them.",
      body: "Check a feature with the SDK, send the user to your upgrade link when it is missing, offer a trial, and sell from a store that carries your brand.",
    },
    "self-hosted-and-on-prem": {
      name: "Self-hosted and on-prem software",
      seoTitle: "Licensing for self-hosted and on-prem",
      description:
        "License software that your customers install in their own network, including networks with no internet, with offline activation by file or pasted text.",
      lead: "Your customer installs your software in their own network, and some networks never reach the internet.",
      body: "The license verifies offline. A machine that can never reach the server activates and renews with a file or pasted text that someone carries back and forth.",
    },
    "desktop-cli-and-plugins": {
      name: "Desktop apps, CLIs and plugins",
      seoTitle: "Licensing for desktop, CLI and plugins",
      description:
        "License desktop apps, command line tools and plugins per installation, with activations per device, limits and renewal.",
      lead: "You sell an app, a command line tool or an extension per installation.",
      body: "Each installation is an instance with its own key pair. You set limits, choose perpetual or subscription terms and let the SDK handle activation and refresh.",
    },
    "ai-on-prem": {
      name: "AI on-prem",
      seoTitle: "Licensing for AI that runs on-prem",
      description:
        "License models and AI tools that run on your customer's hardware, with limits per feature, typed metadata and usage reporting.",
      lead: "Your models and tools run on hardware your customer owns.",
      body: "Set limits per feature, carry typed metadata such as allowed models in the signed license, and read usage when an instance reaches the server.",
    },
    resellers: {
      name: "Vendors with resellers",
      seoTitle: "Licensing for vendors with resellers",
      description:
        "Sell through regional partners and MSPs that each operate with their own issuer and brand, with ceilings you set and a signed report of what they issue.",
      lead: "You sell through regional partners or managed service providers.",
      body: "Each reseller gets a certificate for its own issuer with ceilings you set, and its own brand. A signed emission report supports royalties. Resellers are an enterprise capability.",
    },
    "sales-led": {
      name: "Sold by contract",
      seoTitle: "Licensing for software sold by contract",
      description:
        "Sell enterprise software with no self-service: issue licenses from the dashboard or the API, keep the store off and give customers a portal.",
      lead: "Your customers buy through a contract, not a checkout.",
      body: "Choose the sales-led mode: no store, licenses issued from the dashboard or the API, and a portal where customers see their licenses. You can add payment links for quotes.",
    },
  },
};

const es: UseCasesCopy = {
  seo: {
    title: "Casos de uso de marquekey",
    description:
      "Cómo usan marquekey vendors de software open-core, on-prem, de escritorio, de AI, con revendedores o por contrato para licenciar lo que corre en sus clientes.",
  },
  title: "Para software que corre en la infraestructura de tu cliente.",
  lead: "Seis formas en que los vendors usan marquekey. Todas parten de las mismas tres líneas en tu app.",
  open: "Leer el caso de uso",
  featuresTitle: "Qué ayuda aquí",
  back: "Todos los casos de uso",
  cta: {
    title: "¿Cuál es el tuyo?",
    body: "Instala marquekey o cuéntanos qué vendes.",
    primary: "Instalar marquekey",
    secondary: "Contactar a ventas",
  },
  cases: {
    "open-core": {
      name: "Productos open-core",
      seoTitle: "Licencias para productos open-core",
      description:
        "Cobra por las carpetas enterprise de un producto open-core: un SDK de tres líneas, un gate por feature con link de upgrade, trials y una tienda lista.",
      lead: "Tienes un producto open source con carpetas enterprise y necesitas cobrarlas.",
      body: "Comprueba una feature con el SDK, manda al usuario a tu link de upgrade cuando falta, ofrece un trial y vende desde una tienda con tu marca.",
    },
    "self-hosted-and-on-prem": {
      name: "Software autoalojado y on-prem",
      seoTitle: "Licencias para autoalojado y on-prem",
      description:
        "Licencia software que tus clientes instalan en su propia red, incluidas redes sin internet, con activación offline por archivo o texto pegado.",
      lead: "Tu cliente instala tu software en su propia red, y algunas redes nunca llegan a internet.",
      body: "La licencia se verifica offline. Una máquina que nunca llega al servidor activa y renueva con un archivo o un texto pegado que alguien lleva y trae.",
    },
    "desktop-cli-and-plugins": {
      name: "Apps de escritorio, CLIs y plugins",
      seoTitle: "Licencias para escritorio, CLI y plugins",
      description:
        "Licencia apps de escritorio, herramientas de línea de comandos y plugins por instalación, con activaciones por dispositivo, límites y renovación.",
      lead: "Vendes una app, una herramienta de línea de comandos o una extensión por instalación.",
      body: "Cada instalación es una instancia con su propio par de claves. Fijas límites, eliges términos perpetuos o por suscripción y dejas que el SDK maneje la activación y el refresh.",
    },
    "ai-on-prem": {
      name: "AI on-prem",
      seoTitle: "Licencias para AI que corre on-prem",
      description:
        "Licencia modelos y herramientas de AI que corren en el hardware de tu cliente, con límites por feature, metadata tipada y reporte de uso.",
      lead: "Tus modelos y herramientas corren en hardware de tu cliente.",
      body: "Fija límites por feature, lleva metadata tipada como los modelos permitidos dentro de la licencia firmada y lee el uso cuando una instancia llega al servidor.",
    },
    resellers: {
      name: "Vendors con revendedores",
      seoTitle: "Licencias para vendors con revendedores",
      description:
        "Vende por partners regionales y MSPs que operan con su propio issuer y marca, con techos que tú fijas y un reporte firmado de lo que emiten.",
      lead: "Vendes por partners regionales o proveedores de servicios gestionados.",
      body: "Cada revendedor recibe un certificado para su propio issuer con los techos que tú fijas, y su propia marca. Un reporte de emisión firmado respalda las regalías. Los revendedores son una capability enterprise.",
    },
    "sales-led": {
      name: "Venta por contrato",
      seoTitle: "Licencias para software vendido por contrato",
      description:
        "Vende software enterprise sin autoservicio: emite licencias desde el dashboard o la API, deja la tienda apagada y dale un portal a tus clientes.",
      lead: "Tus clientes compran por contrato, no por un checkout.",
      body: "Elige el modo sales-led: sin tienda, licencias emitidas desde el dashboard o la API, y un portal donde los clientes ven sus licencias. Puedes sumar links de pago para cotizaciones.",
    },
  },
};

const ptBR: UseCasesCopy = {
  seo: {
    title: "Casos de uso · marquekey",
    description:
      "Como vendors de software open-core, on-prem, desktop, de AI, com revendedores e por contrato usam o marquekey para licenciar o que roda nos clientes.",
  },
  title: "Para software que roda na infraestrutura do seu cliente.",
  lead: "Seis jeitos de os vendors usarem o marquekey. Todos partem das mesmas três linhas no seu app.",
  open: "Ler o caso de uso",
  featuresTitle: "O que ajuda aqui",
  back: "Todos os casos de uso",
  cta: {
    title: "Qual é o seu?",
    body: "Instale o marquekey ou conte o que você vende.",
    primary: "Instalar o marquekey",
    secondary: "Falar com vendas",
  },
  cases: {
    "open-core": {
      name: "Produtos open-core",
      seoTitle: "Licenças para produtos open-core",
      description:
        "Cobre pelas pastas enterprise de um produto open-core: um SDK de três linhas, um gate por feature com link de upgrade, trials e uma loja pronta.",
      lead: "Você tem um produto open source com pastas enterprise e precisa cobrar por elas.",
      body: "Confira uma feature com o SDK, mande o usuário ao seu link de upgrade quando faltar, ofereça um trial e venda por uma loja com a sua marca.",
    },
    "self-hosted-and-on-prem": {
      name: "Software auto-hospedado e on-prem",
      seoTitle: "Licenças para auto-hospedado e on-prem",
      description:
        "Licencie software que seus clientes instalam na própria rede, inclusive redes sem internet, com ativação offline por arquivo ou texto colado.",
      lead: "Seu cliente instala seu software na própria rede, e algumas redes nunca chegam à internet.",
      body: "A licença verifica offline. Uma máquina que nunca alcança o servidor ativa e renova com um arquivo ou um texto colado que alguém leva e traz.",
    },
    "desktop-cli-and-plugins": {
      name: "Apps desktop, CLIs e plugins",
      seoTitle: "Licenças para desktop, CLI e plugins",
      description:
        "Licencie apps desktop, ferramentas de linha de comando e plugins por instalação, com ativações por dispositivo, limites e renovação.",
      lead: "Você vende um app, uma ferramenta de linha de comando ou uma extensão por instalação.",
      body: "Cada instalação é uma instância com seu próprio par de chaves. Você define limites, escolhe termos perpétuos ou por assinatura e deixa o SDK cuidar da ativação e do refresh.",
    },
    "ai-on-prem": {
      name: "AI on-prem",
      seoTitle: "Licenças para AI que roda on-prem",
      description:
        "Licencie modelos e ferramentas de AI que rodam no hardware do seu cliente, com limites por feature, metadata tipada e relatório de uso.",
      lead: "Seus modelos e ferramentas rodam em hardware do seu cliente.",
      body: "Defina limites por feature, leve metadata tipada, como os modelos permitidos, dentro da licença assinada e leia o uso quando uma instância chega ao servidor.",
    },
    resellers: {
      name: "Vendors com revendedores",
      seoTitle: "Licenças para vendors com revendedores",
      description:
        "Venda por parceiros regionais e MSPs que operam com seu próprio issuer e marca, com tetos que você define e um relatório assinado do que emitem.",
      lead: "Você vende por parceiros regionais ou provedores de serviços gerenciados.",
      body: "Cada revendedor recebe um certificado para o seu próprio issuer com os tetos que você define, e sua própria marca. Um relatório de emissão assinado apoia os royalties. Revendedores são uma capability enterprise.",
    },
    "sales-led": {
      name: "Venda por contrato",
      seoTitle: "Licenças para software vendido por contrato",
      description:
        "Venda software enterprise sem autoatendimento: emita licenças pelo dashboard ou pela API, deixe a loja desligada e dê um portal aos seus clientes.",
      lead: "Seus clientes compram por contrato, não por um checkout.",
      body: "Escolha o modo sales-led: sem loja, licenças emitidas pelo dashboard ou pela API, e um portal em que os clientes veem suas licenças. Você pode somar links de pagamento para cotações.",
    },
  },
};

export const useCasesCopy: LocalizedCopy<UseCasesCopy> = { en, es, "pt-BR": ptBR };

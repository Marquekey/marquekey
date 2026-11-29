import type { LocalizedCopy, Widen } from "../infra/i18n.ts";
import { sponsorLinks } from "./sponsor.data.ts";

const en = {
  seo: {
    title: "Sponsor marquekey · Support the open source project",
    description:
      "marquekey is open source. Sponsor it monthly on GitHub Sponsors or Open Collective, or donate once with PayPal. Sponsors get public thanks, nothing else.",
  },
  band: {
    title: "Open source, kept afloat by the people who use it.",
    lead: "marquekey Community is free, with no caps. If it saves you work, you can help fund its upkeep. Sponsors get public thanks, never support or roadmap priority.",
    monthly: "Become a sponsor",
    oneTime: "Donate once",
  },
  page: {
    title: "Help keep marquekey open source.",
    lead: "marquekey Community is free to self-host, with no caps. Money from sponsors and donors goes to maintainer time and to the infrastructure the open source project runs on.",
    boundaryTitle: "This is support for the project, not a purchase.",
    boundaryBody:
      "Sponsors and donors get public thanks and nothing else: no support, no private features, no roadmap priority. Everyone gets the same marquekey. If your company needs support or an SLA, that is an Enterprise contract.",
    boundaryAction: "Contact sales",
    waysTitle: "Two ways to help",
    oneTime: {
      title: "Give once",
      body: "No commitment and no account needed. Give whatever amount feels right to you; every amount helps.",
      action: "Donate with PayPal",
    },
    monthly: {
      title: "Sponsor monthly",
      body: "A recurring gift of any size is what lets maintainers plan. Pick the platform you already use; the recognition levels are the same on both.",
      githubAction: "Sponsor on GitHub",
      openCollectiveAction: "Back on Open Collective",
    },
    tiersTitle: "How we say thanks",
    tiers: {
      supporter: { name: "Supporter", recognition: "Your name on the sponsors page." },
      backer: { name: "Backer", recognition: "Your name or a small logo on the sponsors page." },
      sponsor: { name: "Sponsor", recognition: "Your logo on the sponsors page." },
      featured: { name: "Featured sponsor", recognition: "A large logo at the top of the sponsors page." },
    },
    tiersLead:
      "Recognition grows with your support. Each platform shows what every level takes; give what fits you, not what a level asks.",
    anonymousTitle: "Prefer to stay anonymous?",
    anonymousBody:
      "Choose a private sponsorship on GitHub or hide your name on Open Collective, or tell us you would rather not show a logo. We never list anyone without their consent.",
    changeBody: "To add, change or remove your name or logo, write to",
    wallTitle: "Our sponsors",
    wallLead: "Listed by recognition level, in the order they joined.",
    wallEmptyTitle: "Be the first.",
    wallEmptyBody: "Nobody is on this list yet. Sponsor at any level and your name opens it.",
    wallEmptyAction: "Become the first sponsor",
    tierEmpty: "Open",
  },
  contactHref: `mailto:${sponsorLinks.contactEmail}`,
} as const;

export type SponsorCopy = Widen<typeof en>;

const es: SponsorCopy = {
  seo: {
    title: "Patrocina marquekey · Apoya el proyecto open source",
    description:
      "marquekey es open source. Patrocínalo cada mes en GitHub Sponsors u Open Collective o dona una vez en PayPal. Los patrocinadores reciben reconocimiento.",
  },
  band: {
    title: "Open source, sostenido por quienes lo usan.",
    lead: "marquekey Community es gratis y sin límites. Si te ahorra trabajo, puedes ayudar a financiar su mantenimiento. Los patrocinadores reciben reconocimiento público, nunca soporte ni prioridad en la hoja de ruta.",
    monthly: "Hazte patrocinador",
    oneTime: "Donar una vez",
  },
  page: {
    title: "Ayuda a mantener marquekey open source.",
    lead: "marquekey Community es gratis para autoalojar y sin límites. El dinero de patrocinadores y donantes se destina al tiempo de los mantenedores y a la infraestructura sobre la que corre el proyecto open source.",
    boundaryTitle: "Esto es apoyo al proyecto, no una compra.",
    boundaryBody:
      "Los patrocinadores y donantes reciben reconocimiento público y nada más: ni soporte, ni funciones privadas, ni prioridad en la hoja de ruta. Todos obtienen el mismo marquekey. Si tu empresa necesita soporte o un SLA, eso es un contrato Enterprise.",
    boundaryAction: "Contactar a ventas",
    waysTitle: "Dos formas de ayudar",
    oneTime: {
      title: "Da una sola vez",
      body: "Sin compromiso y sin necesidad de crear una cuenta. Da el monto que te parezca justo; todo aporte suma.",
      action: "Donar con PayPal",
    },
    monthly: {
      title: "Patrocina cada mes",
      body: "Un aporte recurrente, del tamaño que sea, es lo que permite a los mantenedores planificar. Elige la plataforma que ya usas; los niveles de reconocimiento son los mismos en ambas.",
      githubAction: "Patrocinar en GitHub",
      openCollectiveAction: "Apoyar en Open Collective",
    },
    tiersTitle: "Cómo damos las gracias",
    tiers: {
      supporter: { name: "Supporter", recognition: "Tu nombre en la página de patrocinadores." },
      backer: { name: "Backer", recognition: "Tu nombre o un logo pequeño en la página de patrocinadores." },
      sponsor: { name: "Sponsor", recognition: "Tu logo en la página de patrocinadores." },
      featured: {
        name: "Patrocinador destacado",
        recognition: "Un logo grande al inicio de la página de patrocinadores.",
      },
    },
    tiersLead:
      "El reconocimiento crece con tu apoyo. Cada plataforma muestra lo que pide cada nivel; da lo que te convenga, no lo que pida un nivel.",
    anonymousTitle: "¿Prefieres permanecer anónimo?",
    anonymousBody:
      "Elige un patrocinio privado en GitHub u oculta tu nombre en Open Collective, o avísanos si prefieres que no mostremos un logo. Nunca listamos a nadie sin su consentimiento.",
    changeBody: "Para agregar, cambiar o quitar tu nombre o logo, escribe a",
    wallTitle: "Nuestros patrocinadores",
    wallLead: "Ordenados por nivel de reconocimiento y por orden de llegada.",
    wallEmptyTitle: "Sé el primero.",
    wallEmptyBody: "Todavía no hay nadie en esta lista. Patrocina en cualquier nivel y tu nombre la abrirá.",
    wallEmptyAction: "Ser el primer patrocinador",
    tierEmpty: "Disponible",
  },
  contactHref: `mailto:${sponsorLinks.contactEmail}`,
};

const ptBR: SponsorCopy = {
  seo: {
    title: "Patrocine o marquekey · Apoie o projeto open source",
    description:
      "O marquekey é open source. Patrocine todo mês no GitHub Sponsors ou Open Collective, ou doe uma vez pelo PayPal. Patrocinadores recebem agradecimento público.",
  },
  band: {
    title: "Open source, mantido por quem usa.",
    lead: "O marquekey Community é gratuito e sem limites. Se ele poupa seu trabalho, você pode ajudar a financiar a manutenção. Patrocinadores recebem agradecimento público, nunca suporte nem prioridade no roadmap.",
    monthly: "Seja um patrocinador",
    oneTime: "Doar uma vez",
  },
  page: {
    title: "Ajude a manter o marquekey open source.",
    lead: "O marquekey Community é gratuito para hospedar por conta própria e sem limites. O dinheiro de patrocinadores e doadores vai para o tempo dos mantenedores e para a infraestrutura em que o projeto open source roda.",
    boundaryTitle: "Isto é apoio ao projeto, não uma compra.",
    boundaryBody:
      "Patrocinadores e doadores recebem agradecimento público e nada mais: sem suporte, sem recursos privados, sem prioridade no roadmap. Todo mundo usa o mesmo marquekey. Se a sua empresa precisa de suporte ou de um SLA, isso é um contrato Enterprise.",
    boundaryAction: "Falar com vendas",
    waysTitle: "Duas formas de ajudar",
    oneTime: {
      title: "Doe uma vez",
      body: "Sem compromisso e sem precisar de conta. Doe o valor que achar justo; qualquer quantia ajuda.",
      action: "Doar com PayPal",
    },
    monthly: {
      title: "Patrocine todo mês",
      body: "Uma contribuição recorrente, de qualquer tamanho, é o que permite aos mantenedores se planejar. Escolha a plataforma que você já usa; os níveis de reconhecimento são os mesmos nas duas.",
      githubAction: "Patrocinar no GitHub",
      openCollectiveAction: "Apoiar no Open Collective",
    },
    tiersTitle: "Como agradecemos",
    tiers: {
      supporter: { name: "Supporter", recognition: "Seu nome na página de patrocinadores." },
      backer: { name: "Backer", recognition: "Seu nome ou um logo pequeno na página de patrocinadores." },
      sponsor: { name: "Sponsor", recognition: "Seu logo na página de patrocinadores." },
      featured: {
        name: "Patrocinador em destaque",
        recognition: "Um logo grande no topo da página de patrocinadores.",
      },
    },
    tiersLead:
      "O reconhecimento cresce com o seu apoio. Cada plataforma mostra o que cada nível pede; contribua com o que fizer sentido para você, não com o que um nível exige.",
    anonymousTitle: "Prefere ficar anônimo?",
    anonymousBody:
      "Escolha um patrocínio privado no GitHub ou oculte seu nome no Open Collective, ou avise que prefere não exibir um logo. Nunca listamos ninguém sem consentimento.",
    changeBody: "Para adicionar, alterar ou remover seu nome ou logo, escreva para",
    wallTitle: "Nossos patrocinadores",
    wallLead: "Organizados por nível de reconhecimento, na ordem em que entraram.",
    wallEmptyTitle: "Seja o primeiro.",
    wallEmptyBody: "Ninguém está nesta lista ainda. Patrocine em qualquer nível e o seu nome abre a fila.",
    wallEmptyAction: "Ser o primeiro patrocinador",
    tierEmpty: "Disponível",
  },
  contactHref: `mailto:${sponsorLinks.contactEmail}`,
};

export const sponsorCopy: LocalizedCopy<SponsorCopy> = { en, es, "pt-BR": ptBR };

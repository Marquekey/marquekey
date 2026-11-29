import { matchLocale } from "../messages/text.ts";
import type { SdkMessageLocale } from "../messages/types.ts";

export interface Labels {
  title: string;
  states: Readonly<Record<"valid" | "grace" | "expired" | "unlicensed" | "paused", string>>;
  messages: Readonly<Record<"valid" | "grace" | "expired" | "unlicensed" | "paused", string>>;
  plan: string;
  customer: string;
  validUntil: string;
  graceUntil: string;
  instance: string;
  features: string;
  limits: string;
  noFeatures: string;
  changeKey: string;
  activateKey: string;
  keyLabel: string;
  keyHint: string;
  activate: string;
  serverSummary: string;
  serverLabel: string;
  serverHint: string;
  saveServer: string;
  serverInvalid: string;
  deactivateSummary: string;
  deactivateHint: string;
  deactivate: string;
  offlineSummary: string;
  offlineHint: string;
  requestKind: string;
  kinds: Readonly<Record<"activation" | "refresh" | "deactivation", string>>;
  generate: string;
  installLabel: string;
  installFile: string;
  install: string;
  takeover: string;
  portal: string;
  upgrade: string;
  support: string;
  forbidden: string;
  done: Readonly<Record<"activate" | "deactivate" | "install" | "takeover" | "request" | "server", string>>;
  keyRequired: string;
  bundleRequired: string;
  failed: string;
  floating: Readonly<Record<"expired" | "poolExhausted", string>>;
}

const en: Labels = {
  title: "License",
  states: {
    valid: "Active",
    grace: "Grace period",
    expired: "Expired",
    unlicensed: "Not activated",
    paused: "Paused",
  },
  messages: {
    valid: "This copy is licensed.",
    grace: "Your license expired on {date} and keeps working until {graceUntil}.",
    expired: "Your license expired on {date}. Activate a new license key to keep using every feature.",
    unlicensed: "This copy has no license. Paste your license key to activate it.",
    paused: "Another copy of this installation is active, for example from a restored backup.",
  },
  plan: "Plan",
  customer: "Customer",
  validUntil: "Valid until",
  graceUntil: "Works until",
  instance: "Installation",
  features: "Included features",
  limits: "Limits",
  noFeatures: "No features are active.",
  changeKey: "Use a different license key",
  activateKey: "Activate a license key",
  keyLabel: "License key",
  keyHint: "Paste the key you received after your purchase.",
  activate: "Activate",
  serverSummary: "License server",
  serverLabel: "Server address",
  serverHint: "Only if your provider gave you an address. Leave it empty to use the default one.",
  saveServer: "Save",
  serverInvalid: "Enter the full address your provider gave you, starting with https://.",
  deactivateSummary: "Deactivate this installation",
  deactivateHint: "This copy stops using the license. You can activate it again with the same key, here or elsewhere.",
  deactivate: "Deactivate",
  offlineSummary: "No internet connection",
  offlineHint: "Generate a request, send it from a computer that is online, and install the response you get back.",
  requestKind: "Request for",
  kinds: { activation: "Activation", refresh: "Renewal", deactivation: "Deactivation" },
  generate: "Generate request",
  installLabel: "Paste the response",
  installFile: "Or choose the response file",
  install: "Install response",
  takeover: "Use it here",
  portal: "Manage licenses",
  upgrade: "Upgrade",
  support: "Get help",
  forbidden: "You do not have access to this page.",
  done: {
    activate: "License activated.",
    deactivate: "This copy is no longer activated.",
    install: "License installed.",
    takeover: "This copy is now the active one.",
    request: "Request file ready.",
    server: "License server saved.",
  },
  keyRequired: "Paste your license key first.",
  bundleRequired: "Paste the response or choose its file first.",
  failed: "That did not work. Check the details and try again.",
  floating: {
    expired:
      "The floating seat of this copy ended on {date} because it could not be renewed. Connect to the network to take a seat again.",
    poolExhausted:
      "Every seat of this floating license is in use. Close the app on another computer and try again, or get more seats at {upgradeUrl}.",
  },
};

const es: Labels = {
  title: "Licencia",
  states: {
    valid: "Activa",
    grace: "Período de gracia",
    expired: "Vencida",
    unlicensed: "Sin activar",
    paused: "En pausa",
  },
  messages: {
    valid: "Esta copia tiene licencia.",
    grace: "Tu licencia venció el {date} y sigue funcionando hasta el {graceUntil}.",
    expired: "Tu licencia venció el {date}. Activa una license key nueva para seguir usando todas las features.",
    unlicensed: "Esta copia no tiene licencia. Pega tu license key para activarla.",
    paused: "Hay otra copia activa de esta instalación, por ejemplo de una copia de seguridad restaurada.",
  },
  plan: "Plan",
  customer: "Cliente",
  validUntil: "Válida hasta",
  graceUntil: "Funciona hasta",
  instance: "Instalación",
  features: "Features incluidas",
  limits: "Límites",
  noFeatures: "No hay features activas.",
  changeKey: "Usar otra license key",
  activateKey: "Activar una license key",
  keyLabel: "License key",
  keyHint: "Pega la key que recibiste al comprar.",
  activate: "Activar",
  serverSummary: "Servidor de licencias",
  serverLabel: "Dirección del servidor",
  serverHint: "Solo si tu proveedor te dio una dirección. Déjala vacía para usar la de siempre.",
  saveServer: "Guardar",
  serverInvalid: "Escribe la dirección completa que te dio tu proveedor, empezando por https://.",
  deactivateSummary: "Desactivar esta instalación",
  deactivateHint:
    "Esta copia deja de usar la licencia. Puedes activarla de nuevo con la misma key, aquí o en otro lugar.",
  deactivate: "Desactivar",
  offlineSummary: "Sin conexión a internet",
  offlineHint: "Genera un pedido, envíalo desde un equipo con internet e instala la respuesta que recibas.",
  requestKind: "Pedido de",
  kinds: { activation: "Activación", refresh: "Renovación", deactivation: "Desactivación" },
  generate: "Generar pedido",
  installLabel: "Pega la respuesta",
  installFile: "O elige el archivo de respuesta",
  install: "Instalar respuesta",
  takeover: "Usarla aquí",
  portal: "Gestionar licencias",
  upgrade: "Mejorar plan",
  support: "Pedir ayuda",
  forbidden: "No tienes acceso a esta página.",
  done: {
    activate: "Licencia activada.",
    deactivate: "Esta copia ya no está activada.",
    install: "Licencia instalada.",
    takeover: "Esta copia es ahora la activa.",
    request: "Archivo de pedido listo.",
    server: "Servidor de licencias guardado.",
  },
  keyRequired: "Pega primero tu license key.",
  bundleRequired: "Pega la respuesta o elige su archivo primero.",
  failed: "No funcionó. Revisa los datos e inténtalo de nuevo.",
  floating: {
    expired:
      "El puesto flotante de esta copia terminó el {date} porque no se pudo renovar. Conéctate a la red para tomar un puesto de nuevo.",
    poolExhausted:
      "Todos los puestos de esta licencia flotante están en uso. Cierra la aplicación en otro equipo e inténtalo de nuevo, o consigue más puestos en {upgradeUrl}.",
  },
};

const ptBR: Labels = {
  title: "Licença",
  states: {
    valid: "Ativa",
    grace: "Período de carência",
    expired: "Vencida",
    unlicensed: "Não ativada",
    paused: "Em pausa",
  },
  messages: {
    valid: "Esta cópia tem licença.",
    grace: "Sua licença venceu em {date} e continua funcionando até {graceUntil}.",
    expired: "Sua licença venceu em {date}. Ative uma nova license key para continuar usando todas as features.",
    unlicensed: "Esta cópia não tem licença. Cole sua license key para ativá-la.",
    paused: "Há outra cópia ativa desta instalação, por exemplo de um backup restaurado.",
  },
  plan: "Plano",
  customer: "Cliente",
  validUntil: "Válida até",
  graceUntil: "Funciona até",
  instance: "Instalação",
  features: "Features incluídas",
  limits: "Limites",
  noFeatures: "Nenhuma feature ativa.",
  changeKey: "Usar outra license key",
  activateKey: "Ativar uma license key",
  keyLabel: "License key",
  keyHint: "Cole a key que você recebeu na compra.",
  activate: "Ativar",
  serverSummary: "Servidor de licenças",
  serverLabel: "Endereço do servidor",
  serverHint: "Só se o seu fornecedor deu um endereço. Deixe vazio para usar o padrão.",
  saveServer: "Salvar",
  serverInvalid: "Digite o endereço completo que o seu fornecedor deu, começando com https://.",
  deactivateSummary: "Desativar esta instalação",
  deactivateHint:
    "Esta cópia deixa de usar a licença. Você pode ativá-la de novo com a mesma key, aqui ou em outro lugar.",
  deactivate: "Desativar",
  offlineSummary: "Sem conexão com a internet",
  offlineHint: "Gere um pedido, envie-o de um computador com internet e instale a resposta que receber.",
  requestKind: "Pedido de",
  kinds: { activation: "Ativação", refresh: "Renovação", deactivation: "Desativação" },
  generate: "Gerar pedido",
  installLabel: "Cole a resposta",
  installFile: "Ou escolha o arquivo de resposta",
  install: "Instalar resposta",
  takeover: "Usar aqui",
  portal: "Gerenciar licenças",
  upgrade: "Fazer upgrade",
  support: "Pedir ajuda",
  forbidden: "Você não tem acesso a esta página.",
  done: {
    activate: "Licença ativada.",
    deactivate: "Esta cópia não está mais ativada.",
    install: "Licença instalada.",
    takeover: "Esta cópia agora é a ativa.",
    request: "Arquivo de pedido pronto.",
    server: "Servidor de licenças salvo.",
  },
  keyRequired: "Cole primeiro sua license key.",
  bundleRequired: "Cole a resposta ou escolha o arquivo primeiro.",
  failed: "Não funcionou. Confira os dados e tente de novo.",
  floating: {
    expired:
      "A vaga flutuante desta cópia terminou em {date} porque não pôde ser renovada. Conecte-se à rede para pegar uma vaga de novo.",
    poolExhausted:
      "Todas as vagas desta licença flutuante estão em uso. Feche o aplicativo em outro computador e tente de novo, ou consiga mais vagas em {upgradeUrl}.",
  },
};

export type ScreenLocale = SdkMessageLocale;

const CATALOG: Readonly<Record<ScreenLocale, Labels>> = { en, es, "pt-BR": ptBR };

export function labelsOf(locale: ScreenLocale): Labels {
  return CATALOG[locale];
}

export function localeFromHeader(header: string | null): ScreenLocale | null {
  for (const part of (header ?? "").split(",")) {
    const found = matchLocale(part.split(";")[0]?.trim());
    if (found !== null) {
      return found;
    }
  }
  return null;
}

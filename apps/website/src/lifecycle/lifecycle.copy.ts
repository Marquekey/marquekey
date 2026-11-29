import type { LocalizedCopy, Widen } from "../infra/i18n.ts";

const en = {
  title: "After the sale, every move is one click away.",
  lead: "Convert, upgrade, add seats, suspend, resume, rotate or revoke. Do it from the dashboard, the API, the CLI or your AI agent. Each change reaches the app on its next refresh and fires a signed webhook.",
  actionsLabel: "Try an action",
  licenseLabel: "License",
  customer: "Pine & Co",
  key: "mk_lic_live_",
  appCheck: 'license.has("sso")',
  logLabel: "Activity",
  reset: "Start over",
  summary:
    "An interactive license. Buttons change its state, and each action adds a line to the activity log with the surface it came from.",
  statuses: { trial: "Trial", active: "Active", suspended: "Suspended", revoked: "Revoked" },
  surfaces: ["Dashboard", "API", "CLI", "AI agent"],
  actions: [
    { id: "convert", label: "Convert to paid", log: "Trial converted to Team, yearly" },
    { id: "seats", label: "Add 10 seats", log: "Seats raised to {seats}" },
    { id: "upgrade", label: "Upgrade to Business", log: "Plan changed to Business, sso unlocked" },
    { id: "suspend", label: "Suspend", log: "License suspended" },
    { id: "resume", label: "Resume", log: "License resumed" },
    { id: "rotate", label: "Rotate key", log: "Key rotated, old key stops activating" },
    { id: "revoke", label: "Revoke", log: "License revoked" },
  ],
  webhookSent: "webhook sent",
  start: "Trial started from the Client Store",
  seatsLabel: "Seats",
  planLabel: "Plan",
  plans: { team: "Team", business: "Business" },
} as const;

export type LifecycleCopy = Widen<typeof en>;

const es: LifecycleCopy = {
  title: "Después de la venta, cada cambio está a un clic.",
  lead: "Convierte, mejora el plan, agrega asientos, suspende, reanuda, rota o revoca. Hazlo desde el panel, la API, la CLI o tu agente de IA. Cada cambio llega a la app en su próxima actualización y dispara un webhook firmado.",
  actionsLabel: "Prueba una acción",
  licenseLabel: "Licencia",
  customer: "Pine & Co",
  key: "mk_lic_live_",
  appCheck: 'license.has("sso")',
  logLabel: "Actividad",
  reset: "Reiniciar",
  summary:
    "Una licencia interactiva. Los botones cambian su estado y cada acción agrega una línea al registro de actividad con la superficie de origen.",
  statuses: { trial: "Prueba", active: "Activa", suspended: "Suspendida", revoked: "Revocada" },
  surfaces: ["Panel", "API", "CLI", "Agente de IA"],
  actions: [
    { id: "convert", label: "Convertir a pago", log: "Prueba convertida a Team, anual" },
    { id: "seats", label: "Agregar 10 asientos", log: "Asientos aumentados a {seats}" },
    { id: "upgrade", label: "Mejorar a Business", log: "Plan cambiado a Business, sso desbloqueado" },
    { id: "suspend", label: "Suspender", log: "Licencia suspendida" },
    { id: "resume", label: "Reanudar", log: "Licencia reanudada" },
    { id: "rotate", label: "Rotar clave", log: "Clave rotada, la clave anterior deja de activar" },
    { id: "revoke", label: "Revocar", log: "Licencia revocada" },
  ],
  webhookSent: "webhook enviado",
  start: "Prueba iniciada desde el Client Store",
  seatsLabel: "Asientos",
  planLabel: "Plan",
  plans: { team: "Team", business: "Business" },
};

const ptBR: LifecycleCopy = {
  title: "Depois da venda, cada mudança está a um clique.",
  lead: "Converta, faça upgrade, adicione assentos, suspenda, retome, rotacione ou revogue. Faça isso pelo painel, pela API, pela CLI ou pelo seu agente de IA. Cada mudança chega ao app na próxima atualização e dispara um webhook assinado.",
  actionsLabel: "Experimente uma ação",
  licenseLabel: "Licença",
  customer: "Pine & Co",
  key: "mk_lic_live_",
  appCheck: 'license.has("sso")',
  logLabel: "Atividade",
  reset: "Recomeçar",
  summary:
    "Uma licença interativa. Os botões mudam o estado dela e cada ação adiciona uma linha ao registro de atividade com a superfície de origem.",
  statuses: { trial: "Teste", active: "Ativa", suspended: "Suspensa", revoked: "Revogada" },
  surfaces: ["Painel", "API", "CLI", "Agente de IA"],
  actions: [
    { id: "convert", label: "Converter para pago", log: "Teste convertido para Team, anual" },
    { id: "seats", label: "Adicionar 10 assentos", log: "Assentos aumentados para {seats}" },
    { id: "upgrade", label: "Fazer upgrade para Business", log: "Plano alterado para Business, sso liberado" },
    { id: "suspend", label: "Suspender", log: "Licença suspensa" },
    { id: "resume", label: "Retomar", log: "Licença retomada" },
    { id: "rotate", label: "Rotacionar chave", log: "Chave rotacionada, a chave antiga deixa de ativar" },
    { id: "revoke", label: "Revogar", log: "Licença revogada" },
  ],
  webhookSent: "webhook enviado",
  start: "Teste iniciado pelo Client Store",
  seatsLabel: "Assentos",
  planLabel: "Plano",
  plans: { team: "Team", business: "Business" },
};

export const lifecycleCopy: LocalizedCopy<LifecycleCopy> = { en, es, "pt-BR": ptBR };

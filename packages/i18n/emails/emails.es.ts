import type { EmailDefaults } from "./emails.catalog.ts";

export const EMAILS_ES: EmailDefaults = {
  license_key: {
    subject: "Tu license key de {{product.name}}",
    body: "Hola {{customer.name}},\n\nEsta es la license key de {{product.name}}:\n\n**{{license.key}}**\n\nGuárdala bien. Solo se muestra en este email y activa el producto en tus servidores.\n\nActívala desde tu portal: [{{portal.url}}]({{portal.url}})",
  },
  order_ready: {
    subject: "Tu pedido de {{product.name}} está listo",
    body: "Hola {{customer.name}},\n\nGracias por tu compra de {{product.name}} ({{order.total}}). Tu licencia está lista.\n\nMírala en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  magic_link: {
    subject: "Tu enlace para entrar",
    body: "Usa este enlace para entrar. Funciona una vez y vence en {{link.minutes}} minutos.\n\n[Entrar]({{link.url}})",
  },
  trial_started: {
    subject: "Empezó tu trial de {{product.name}}",
    body: "Hola {{customer.name}},\n\nTu trial de {{product.name}} dura hasta el {{trial.endsAt}}.\n\nAdminístralo en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  trial_ending: {
    subject: "Tu trial de {{product.name}} termina el {{trial.endsAt}}",
    body: "Hola {{customer.name}},\n\nTu trial de {{product.name}} termina el {{trial.endsAt}}. Para seguir usándolo, elige una de las opciones de abajo.",
  },
  trial_ended: {
    subject: "Terminó tu trial de {{product.name}}",
    body: "Hola {{customer.name}},\n\nTu trial de {{product.name}} terminó. No se borró nada. Puedes continuar con una de las opciones de abajo.",
  },
  subscription_ending: {
    subject: "Tu suscripción a {{product.name}} termina",
    body: "Hola {{customer.name}},\n\nTu suscripción a {{product.name}} termina el {{subscription.endsAt}}.\n\nPara conservar tu licencia, renuévala en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  renewal_upcoming: {
    subject: "Tu licencia de {{product.name}} vence pronto",
    body: "Hola {{customer.name}},\n\nTu licencia de {{product.name}} vence el {{license.endsAt}}.\n\nEscríbenos para renovarla o revísala en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_grace: {
    subject: "Acción necesaria: pago de {{product.name}}",
    body: "Hola {{customer.name}},\n\nTu contrato de {{product.name}} terminó sin un pago. Tu licencia sigue funcionando hasta el {{grace.endsAt}}.\n\nRevísalo en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  limit_reached: {
    subject: "{{product.name}} llegó a un límite",
    body: "Hola {{customer.name}},\n\nTu licencia de {{product.name}} llegó a su límite: {{limit.name}}.\n\nMira tu uso en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_link: {
    subject: "Tu enlace de pago de {{product.name}}",
    body: "Hola {{customer.name}},\n\nUsa este enlace para pagar {{product.name}}. Vence el {{payment.expiresAt}}.\n\n[Pagar ahora]({{payment.url}})",
  },
  activation_link: {
    subject: "Activa {{product.name}}",
    body: "Hola {{customer.name}},\n\nUsa este enlace para activar {{product.name}}. Funciona una vez y vence el {{activation.expiresAt}}.\n\n[Activar]({{activation.url}})",
  },
  sales_contact_received: {
    subject: "Nueva consulta de ventas por {{product.name}}",
    body: "{{contact.name}} ({{contact.email}}) escribió sobre {{product.name}}:\n\n{{contact.message}}",
  },
  takeover_notice: {
    subject: "Tu licencia de {{product.name}} pasó a otro servidor",
    body: "Hola {{customer.name}},\n\nTu licencia de {{product.name}} ahora está activa en {{instance.name}}.\n\nSi no fuiste tú, revísala en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_preview: {
    subject: "Vista previa del uso de {{product.name}}",
    body: "Hola {{customer.name}},\n\nEl cobro por uso hasta ahora de {{product.name}} es {{usage.amount}} ({{usage.estimated}}). El período termina el {{period.endsAt}}. {{usage.billedSeparately}}\n\nMira el detalle en tu portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_invoiced: {
    subject: "Se facturó el uso de {{product.name}}",
    body: "Hola {{customer.name}},\n\nSe facturó el uso por encima de tu plan de {{product.name}}: {{usage.amount}}. El período terminó el {{period.endsAt}}.\n\nMira el detalle en tu portal: [{{portal.url}}]({{portal.url}})",
  },
};

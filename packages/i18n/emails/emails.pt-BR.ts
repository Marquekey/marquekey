import type { EmailDefaults } from "./emails.catalog.ts";

export const EMAILS_PT_BR: EmailDefaults = {
  license_key: {
    subject: "Sua license key do {{product.name}}",
    body: "Olá {{customer.name}},\n\nEsta é a license key do {{product.name}}:\n\n**{{license.key}}**\n\nGuarde-a bem. Ela aparece apenas neste email e ativa o produto nos seus servidores.\n\nAtive-a pelo seu portal: [{{portal.url}}]({{portal.url}})",
  },
  order_ready: {
    subject: "Seu pedido do {{product.name}} está pronto",
    body: "Olá {{customer.name}},\n\nObrigado pela compra do {{product.name}} ({{order.total}}). Sua licença está pronta.\n\nVeja-a no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  magic_link: {
    subject: "Seu link para entrar",
    body: "Use este link para entrar. Ele funciona uma vez e expira em {{link.minutes}} minutos.\n\n[Entrar]({{link.url}})",
  },
  trial_started: {
    subject: "Seu trial do {{product.name}} começou",
    body: "Olá {{customer.name}},\n\nSeu trial do {{product.name}} vai até {{trial.endsAt}}.\n\nGerencie-o no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  trial_ending: {
    subject: "Seu trial do {{product.name}} termina em {{trial.endsAt}}",
    body: "Olá {{customer.name}},\n\nSeu trial do {{product.name}} termina em {{trial.endsAt}}. Para continuar usando, escolha uma das opções abaixo.",
  },
  trial_ended: {
    subject: "Seu trial do {{product.name}} terminou",
    body: "Olá {{customer.name}},\n\nSeu trial do {{product.name}} terminou. Nada foi apagado. Você pode continuar com uma das opções abaixo.",
  },
  subscription_ending: {
    subject: "Sua assinatura do {{product.name}} está terminando",
    body: "Olá {{customer.name}},\n\nSua assinatura do {{product.name}} termina em {{subscription.endsAt}}.\n\nPara manter sua licença, renove-a no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  renewal_upcoming: {
    subject: "Sua licença do {{product.name}} vence em breve",
    body: "Olá {{customer.name}},\n\nSua licença do {{product.name}} vence em {{license.endsAt}}.\n\nFale conosco para renová-la ou veja-a no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_grace: {
    subject: "Ação necessária: pagamento do {{product.name}}",
    body: "Olá {{customer.name}},\n\nSeu contrato do {{product.name}} terminou sem pagamento. Sua licença continua funcionando até {{grace.endsAt}}.\n\nVeja no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  limit_reached: {
    subject: "{{product.name}} atingiu um limite",
    body: "Olá {{customer.name}},\n\nSua licença do {{product.name}} atingiu o limite: {{limit.name}}.\n\nVeja seu uso no portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_link: {
    subject: "Seu link de pagamento do {{product.name}}",
    body: "Olá {{customer.name}},\n\nUse este link para pagar o {{product.name}}. Ele expira em {{payment.expiresAt}}.\n\n[Pagar agora]({{payment.url}})",
  },
  activation_link: {
    subject: "Ative o {{product.name}}",
    body: "Olá {{customer.name}},\n\nUse este link para ativar o {{product.name}}. Ele funciona uma vez e expira em {{activation.expiresAt}}.\n\n[Ativar]({{activation.url}})",
  },
  sales_contact_received: {
    subject: "Nova consulta de vendas sobre {{product.name}}",
    body: "{{contact.name}} ({{contact.email}}) escreveu sobre {{product.name}}:\n\n{{contact.message}}",
  },
  takeover_notice: {
    subject: "Sua licença do {{product.name}} foi para outro servidor",
    body: "Olá {{customer.name}},\n\nSua licença do {{product.name}} agora está ativa em {{instance.name}}.\n\nSe não foi você, veja no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_preview: {
    subject: "Prévia do uso do {{product.name}}",
    body: "Olá {{customer.name}},\n\nA cobrança de uso até agora do {{product.name}} é {{usage.amount}} ({{usage.estimated}}). O período termina em {{period.endsAt}}. {{usage.billedSeparately}}\n\nVeja o detalhe no seu portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_invoiced: {
    subject: "O uso do {{product.name}} foi faturado",
    body: "Olá {{customer.name}},\n\nO uso acima do seu plano do {{product.name}} foi faturado: {{usage.amount}}. O período terminou em {{period.endsAt}}.\n\nVeja o detalhe no seu portal: [{{portal.url}}]({{portal.url}})",
  },
};

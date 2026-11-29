import type { SdkMessages } from "./types.ts";

export const ptBR = {
  instance_limit_reached:
    "As {n} ativações desta licença estão em uso. Desative uma no portal ({portalUrl}) ou peça mais a {vendorName}.",
  license_expired: "Sua licença expirou em {date}. Renove em {renewUrl}.",
  feature_not_licensed: "{feature} não está incluído no seu plano de {vendorName}. Faça upgrade em {upgradeUrl}.",
  clock_skew:
    "O relógio deste computador está com mais de 5 minutos de diferença. Corrija a data e a hora e tente novamente.",
  clock_rollback: "O relógio deste computador voltou no tempo. Corrija a data e a hora e a licença será recuperada.",
  instance_mismatch: "Esta licença pertence a outra instalação. Ative-a novamente nesta.",
  trial_instance_mismatch: "Este trial pertence à instalação que o solicitou. Use-o lá ou compre uma licença.",
  not_yet_valid: "Esta licença só é válida a partir de {date}. Verifique a data e a hora deste computador.",
  invalid_license_key: "Esta license key não é válida para este produto e modo. Verifique e tente novamente.",
  invalid_document: "A licença armazenada não é válida. Ative-a novamente ou instale um novo arquivo de licença.",
  revoked_issuer:
    "Esta licença não é mais confiável. Conecte-se à internet para atualizá-la ou peça um novo arquivo de licença a {vendorName}.",
  takeover_required:
    "Há outra cópia ativa desta instalação, por exemplo de um backup restaurado. Confirme para usá-la aqui.",
  limit_reached: "Você atingiu o limite de {limitLabel} ({n}). Faça upgrade em {upgradeUrl}.",
  artifact_integrity_failed:
    "O arquivo baixado está corrompido ou foi alterado. Tente novamente; se continuar, fale com {vendorName}.",
  takeover_rate_limited: "Muitas transferências em pouco tempo. Tente novamente depois de {retryAfter}.",
  "server_status.suspended": "{vendorName} suspendeu sua licença. Fale com o suporte em {supportUrl}.",
  "server_status.ended": "O contrato desta licença terminou. Fale com {vendorName} em {supportUrl}.",
  "server_status.revoked": "{vendorName} revogou sua licença. Fale com o suporte em {supportUrl}.",
} as const satisfies SdkMessages;

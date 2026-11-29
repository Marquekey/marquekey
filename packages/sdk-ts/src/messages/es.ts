import type { SdkMessages } from "./types.ts";

export const es = {
  instance_limit_reached:
    "Las {n} activaciones de esta licencia están en uso. Desactiva una en el portal ({portalUrl}) o pide más a {vendorName}.",
  license_expired: "Tu licencia venció el {date}. Renuévala en {renewUrl}.",
  feature_not_licensed: "{feature} no está incluido en tu plan de {vendorName}. Mejora tu plan en {upgradeUrl}.",
  clock_skew:
    "El reloj de este equipo tiene más de 5 minutos de diferencia. Corrige la fecha y la hora e inténtalo de nuevo.",
  clock_rollback: "El reloj de este equipo se atrasó. Corrige la fecha y la hora y la licencia se recuperará.",
  instance_mismatch: "Esta licencia pertenece a otra instalación. Actívala de nuevo en esta.",
  trial_instance_mismatch: "Este trial pertenece a la instalación que lo pidió. Úsalo allí o compra una licencia.",
  not_yet_valid: "Esta licencia no es válida hasta el {date}. Revisa la fecha y la hora de este equipo.",
  invalid_license_key: "Esta license key no es válida para este producto y modo. Revísala e inténtalo de nuevo.",
  invalid_document: "La licencia guardada no es válida. Actívala de nuevo o instala un archivo de licencia nuevo.",
  revoked_issuer:
    "Esta licencia ya no es de confianza. Conéctate a internet para actualizarla o pide un archivo de licencia nuevo a {vendorName}.",
  takeover_required:
    "Hay otra copia activa de esta instalación, por ejemplo de una copia de seguridad restaurada. Confirma para usarla aquí.",
  limit_reached: "Alcanzaste el límite de {limitLabel} ({n}). Mejora tu plan en {upgradeUrl}.",
  artifact_integrity_failed:
    "El archivo descargado está dañado o fue modificado. Inténtalo de nuevo; si se repite, contacta a {vendorName}.",
  takeover_rate_limited: "Demasiados traspasos en poco tiempo. Inténtalo de nuevo después de {retryAfter}.",
  "server_status.suspended": "{vendorName} suspendió tu licencia. Contacta con soporte en {supportUrl}.",
  "server_status.ended": "El contrato de esta licencia terminó. Contacta con {vendorName} en {supportUrl}.",
  "server_status.revoked": "{vendorName} revocó tu licencia. Contacta con soporte en {supportUrl}.",
} as const satisfies SdkMessages;

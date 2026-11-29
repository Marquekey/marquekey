import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { sendJson } from "./api-error.ts";

const CEREMONY_MESSAGES: Record<string, MessageDescriptor> = {
  NotAllowedError: msg`The passkey request was cancelled or timed out.`,
  InvalidStateError: msg`This authenticator already has a passkey for your account.`,
  SecurityError: msg`Passkeys need a domain name over a secure connection.`,
};

async function runCeremony(ceremony: () => Promise<Credential | null>): Promise<PublicKeyCredentialJSON> {
  if (typeof PublicKeyCredential === "undefined" || !("parseRequestOptionsFromJSON" in PublicKeyCredential)) {
    throw new Error(i18n._(msg`This browser does not support passkeys.`));
  }
  const credential = await ceremony().catch((cause: unknown) => {
    const name = cause instanceof DOMException ? cause.name : "";
    throw new Error(i18n._(CEREMONY_MESSAGES[name] ?? msg`The passkey request failed.`));
  });
  if (!(credential instanceof PublicKeyCredential)) {
    throw new Error(i18n._(msg`The passkey request was cancelled.`));
  }
  return credential.toJSON();
}

export function createPasskey(options: PublicKeyCredentialCreationOptionsJSON) {
  return runCeremony(() =>
    navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) }),
  );
}

export function assertPasskey(options: PublicKeyCredentialRequestOptionsJSON) {
  return runCeremony(() =>
    navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) }),
  );
}

export async function sessionPasskeyProof() {
  const options = await sendJson<PublicKeyCredentialRequestOptionsJSON>("POST", "/v1/sessions/passkey-challenge");
  return { passkey: await assertPasskey(options) };
}

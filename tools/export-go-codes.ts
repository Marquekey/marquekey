import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REQUEST_ERRORS } from "../packages/format/src/request-support.ts";
import {
  EXPIRED_REASONS,
  VERIFIER_ERRORS,
  VERIFIER_TO_SDK,
  VERIFIER_WARNINGS,
} from "../packages/format/src/verifier-errors.ts";
import { tidy } from "../packages/sdk-ts/src/guard.ts";
import { sdkMessage } from "../packages/sdk-ts/src/messages/index.ts";
import { repositoryRoot } from "./files.ts";

export const GO_CODES_PATH = "packages/sdk-go/testdata/codes.json";

export const GO_MESSAGES_PATH = "packages/sdk-go/testdata/messages.json";

const MESSAGE_LOCALES: (string | null)[] = [null, "en", "es", "pt-BR", "pt", "es-MX", "pt_br", "fr"];
const MESSAGE_PARAMS = [
  { feature: "sso", vendorName: "Acme", upgradeUrl: "https://acme.test/upgrade" },
  { feature: "sso", vendorName: "", upgradeUrl: "" },
];

export function goMessages() {
  return MESSAGE_LOCALES.flatMap((locale) =>
    MESSAGE_PARAMS.map((params) => ({
      locale,
      ...params,
      message: tidy(sdkMessage("feature_not_licensed", locale ?? undefined, params)),
    })),
  );
}

export function goCodes() {
  return {
    verifierErrors: [...VERIFIER_ERRORS],
    verifierWarnings: [...VERIFIER_WARNINGS],
    expiredReasons: [...EXPIRED_REASONS],
    requestErrors: [...REQUEST_ERRORS],
    verifierToSdk: { ...VERIFIER_TO_SDK },
  };
}

if (import.meta.main) {
  await writeFile(join(repositoryRoot(), GO_CODES_PATH), `${JSON.stringify(goCodes(), null, 2)}\n`);
  await writeFile(join(repositoryRoot(), GO_MESSAGES_PATH), `${JSON.stringify(goMessages(), null, 2)}\n`);
  console.log(`export-go-codes: wrote ${GO_CODES_PATH} and ${GO_MESSAGES_PATH}`);
}

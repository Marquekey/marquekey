import { defineMessage } from "@marquekey/i18n";
import { AppError } from "../infra/errors.ts";

const CATALOG_KEY_MAX_LENGTH = 64;

const SNAKE_FORM = /^[a-z][a-z0-9]*([_-][a-z0-9]+)*([.][a-z][a-zA-Z0-9_]*)?$/;
const CAMEL_FORM = /^[a-z][a-zA-Z0-9]*([.][a-z][a-zA-Z0-9]*)?$/;

export function isCatalogKey(key: string): boolean {
  return key.length >= 1 && key.length <= CATALOG_KEY_MAX_LENGTH && (SNAKE_FORM.test(key) || CAMEL_FORM.test(key));
}

export function assertCatalogKey(key: string) {
  if (!isCatalogKey(key)) {
    throw new AppError(
      "invalid_feature_key",
      defineMessage("{key} is not a valid id"),
      { key: key.slice(0, CATALOG_KEY_MAX_LENGTH) },
      { key: key.slice(0, CATALOG_KEY_MAX_LENGTH) },
    );
  }
}

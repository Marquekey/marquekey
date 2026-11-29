/// <reference types="bun" />

import { mock } from "bun:test";
import assert from "node:assert/strict";
import { test } from "node:test";
import { i18n } from "@lingui/core";

mock.module("@lingui/core/macro", () => ({
  msg: (strings: TemplateStringsArray) => ({ id: strings.join(""), message: strings.join("") }),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));

const { formatBytes, formatMegabytes } = await import("./format.ts");

test("sizes use binary units and the number format of the active language", () => {
  i18n.loadAndActivate({ locale: "es", messages: {} });
  assert.equal(formatBytes(1536), "1,5 KiB");
  assert.equal(formatBytes(1), "1 byte");
  assert.equal(formatMegabytes(1536), "1,5 GiB");
  assert.equal(formatBytes(3 * 1024 ** 4), "3 TiB");
  i18n.loadAndActivate({ locale: "en", messages: {} });
  assert.equal(formatBytes(1536), "1.5 KiB");
});

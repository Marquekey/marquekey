import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { LOCALE_CODES } from "./i18n.locales.ts";

const WARN_GZIP_BYTES = 150 * 1024;

for (const locale of LOCALE_CODES) {
  const compiled = await readFile(new URL(`../locales/${locale}/ui.mjs`, import.meta.url));
  const gzipBytes = gzipSync(compiled).length;
  const kilobytes = (gzipBytes / 1024).toFixed(1);
  console.log(`i18n size: ${locale} ui catalog is ${kilobytes} KB gzip`);
  if (gzipBytes > WARN_GZIP_BYTES) {
    console.log(
      `::warning::the ${locale} ui catalog is ${kilobytes} KB gzip, over the ${WARN_GZIP_BYTES / 1024} KB reference`,
    );
  }
}

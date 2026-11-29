import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { siteConfig } from "../src/infra/site.config.ts";

export const GO_IMPORT_HOST = new URL(siteConfig.origin).host;
export const DOCS_ORIGIN = siteConfig.docsUrl;
const ROOT_MODULE = `${GO_IMPORT_HOST}/go`;
const SDK_DIRECTORY = "packages/sdk-go";

export const GO_MODULES: readonly { page: string; module: string; directory: string }[] = [
  { page: "/go.html", module: ROOT_MODULE, directory: SDK_DIRECTORY },
  { page: "/go/format.html", module: `${ROOT_MODULE}/format`, directory: `${SDK_DIRECTORY}/format` },
];

export function goImportPage(module: string, directory: string, repoUrl: string): string {
  const tree = `${repoUrl}/tree/main/${directory}`;
  const blob = `${repoUrl}/blob/main/${directory}`;
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta name="go-import" content="${module} git ${repoUrl} ${directory}">`,
    `<meta name="go-source" content="${module} ${tree} ${tree}{/dir} ${blob}{/dir}/{file}#L{line}">`,
    '<meta name="robots" content="noindex">',
    `<title>${module}</title>`,
    "</head>",
    "<body>",
    `<p><code>go get ${module}</code></p>`,
    `<p><a href="${DOCS_ORIGIN}/">${DOCS_ORIGIN}</a></p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export function writeGoImportPages(dist: string, repoUrl: string): void {
  for (const { page, module, directory } of GO_MODULES) {
    const file = join(dist, page);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, goImportPage(module, directory, repoUrl));
  }
}

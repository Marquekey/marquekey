import { createServer, type Server, type ServerResponse } from "node:http";
import { GO_IMPORT_HOST, GO_MODULES, goImportPage } from "../../apps/website/tools/go-import.ts";

export function vanityMeta(pathname: string, repository: string): string | null {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  if (segments[0] !== "go") {
    return null;
  }
  const page = segments[1] === "format" ? "/go/format.html" : "/go.html";
  const module = GO_MODULES.find((entry) => entry.page === page);
  return module === undefined ? null : goImportPage(module.module, module.directory, repository);
}

const OFF_HOST_PAGE = `<!doctype html><html><head></head><body>redirected outside ${GO_IMPORT_HOST}</body></html>`;

function isVanityHost(location: string): boolean {
  try {
    return new URL(location, `http://${GO_IMPORT_HOST}`).host === GO_IMPORT_HOST;
  } catch {
    return false;
  }
}

function respond(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
}

export function startVanityProxy(options: { port: number; repository: string; upstream?: string }): Promise<Server> {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://placeholder.invalid");
    const absolute = (request.url ?? "").includes("://") ? new URL(request.url as string) : null;
    const host = (absolute?.host ?? request.headers.host ?? "").split(":")[0];
    if (host !== GO_IMPORT_HOST) {
      respond(response, 404, "not found");
      return;
    }
    if (options.upstream !== undefined) {
      try {
        const proxied = await fetch(`${options.upstream}${url.pathname}${url.search}`, {
          headers: { host: GO_IMPORT_HOST },
          redirect: "manual",
        });
        const location = proxied.headers.get("location");
        if (proxied.status >= 300 && proxied.status < 400 && location !== null && !isVanityHost(location)) {
          respond(response, 200, OFF_HOST_PAGE);
          return;
        }
        respond(response, proxied.status, await proxied.text());
      } catch (error) {
        respond(response, 502, `upstream failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    const body = vanityMeta(url.pathname, options.repository);
    respond(response, body === null ? 404 : 200, body ?? "not found");
  });
  return new Promise((resolve) => server.listen(options.port, "127.0.0.1", () => resolve(server)));
}

if (import.meta.main) {
  const [port, repository, upstream] = process.argv.slice(2);
  if (port === undefined || repository === undefined) {
    console.error("usage: bun vanity-proxy.ts <port> <repository url> [upstream url]");
    process.exit(2);
  }
  await startVanityProxy({ port: Number(port), repository, upstream });
  console.log(`vanity proxy on 127.0.0.1:${port}`);
}

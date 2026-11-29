import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import type { App } from "./context.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export function serveWeb(app: App, dist: string) {
  const root = resolve(dist);
  app.get("/*", async (c, next) => {
    if (c.req.path.startsWith("/v1/")) {
      return next();
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(c.req.path);
    } catch {
      return next();
    }
    const candidate = resolve(root, `.${decoded}`);
    const inside = relative(root, candidate);
    if (inside.startsWith("..") || isAbsolute(inside)) {
      return next();
    }
    const file = (await stat(candidate).catch(() => null))?.isFile() ? candidate : join(root, "index.html");
    const content = await readFile(file).catch(() => null);
    if (!content) {
      return next();
    }
    return c.body(content, 200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": file.startsWith(`${root}/assets/`) ? "public, max-age=31536000, immutable" : "no-cache",
    });
  });
}

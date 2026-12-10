import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";

import type { FastifyInstance } from "fastify";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8"
};

/** The built dashboard (`apps/dashboard/dist`), or undefined when it was not built. */
export function locateDashboard(): string | undefined {
  try {
    const root = join(dirname(require.resolve("@openblog/dashboard/package.json")), "dist");
    return statSync(join(root, "index.html")).isFile() ? root : undefined;
  } catch {
    return undefined;
  }
}

function listFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(root, path);
    return entry.isFile() && CONTENT_TYPES[extname(entry.name)] ? [path] : [];
  });
}

/**
 * Serves the dashboard's static files (ADR-051): `/` is its page, the rest are its modules and
 * stylesheet. One route per file found at start-up, read into memory, so no request path ever
 * reaches the file system. The files are public: everything they do goes through the API key.
 */
export function registerDashboard(app: FastifyInstance, root: string): number {
  const files = listFiles(root);
  for (const file of files) {
    const body = readFileSync(file);
    const type = CONTENT_TYPES[extname(file)]!;
    const urlPath = `/${relative(root, file).split(sep).join("/")}`;
    const routes = urlPath === "/index.html" ? ["/", "/index.html"] : [urlPath];
    for (const url of routes) {
      app.get(url, { schema: { hide: true } }, async (_request, reply) =>
        reply
          .header("content-type", type)
          // The page is small and versioned with the server: always revalidate.
          .header("cache-control", "no-cache")
          .send(body)
      );
    }
  }
  return files.length;
}

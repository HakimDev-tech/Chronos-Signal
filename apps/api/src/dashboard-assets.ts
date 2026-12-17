import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

export async function registerDashboardAssets(app: FastifyInstance, root: string): Promise<void> {
  const dashboardRoot = path.resolve(root);
  const indexPath = path.join(dashboardRoot, "index.html");

  app.get("/", async (_request, reply) => {
    const html = await readFile(indexPath);
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-cache").send(html);
  });

  app.get("/*", async (request, reply) => {
    const wildcard = (request.params as { "*"?: string })["*"] ?? "";
    let relativePath: string;
    try {
      relativePath = decodeURIComponent(wildcard);
    } catch {
      return reply.code(400).send({ error: "Invalid asset path" });
    }

    const filePath = path.resolve(dashboardRoot, relativePath);
    const relativeToRoot = path.relative(dashboardRoot, filePath);
    if (!relativeToRoot || relativeToRoot === ".." || relativeToRoot.startsWith(".." + path.sep) || path.isAbsolute(relativeToRoot)) {
      return reply.code(404).send({ error: "Not Found" });
    }

    try {
      const content = await readFile(filePath);
      const extension = path.extname(filePath).toLowerCase();
      return reply
        .type(contentTypes[extension] ?? "application/octet-stream")
        .header("cache-control", relativeToRoot.startsWith("assets" + path.sep) ? "public, max-age=31536000, immutable" : "no-cache")
        .send(content);
    } catch {
      if (request.headers.accept?.includes("text/html")) {
        const html = await readFile(indexPath);
        return reply.type("text/html; charset=utf-8").header("cache-control", "no-cache").send(html);
      }
      return reply.code(404).send({ error: "Not Found" });
    }
  });
}

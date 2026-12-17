import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { registerDashboardAssets } from "./dashboard-assets.js";

describe("dashboard asset serving", () => {
  let app: FastifyInstance | undefined;
  let root: string | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("serves the dashboard, immutable assets, and SPA routes", async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "chronos-dashboard-"));
    await mkdir(path.join(root, "assets"));
    await writeFile(path.join(root, "index.html"), "<html>Chronos</html>");
    await writeFile(path.join(root, "assets", "app.js"), "console.log('ready')");
    app = Fastify();
    await registerDashboardAssets(app, root);

    const home = await app.inject({ method: "GET", url: "/" });
    const asset = await app.inject({ method: "GET", url: "/assets/app.js" });
    const route = await app.inject({ method: "GET", url: "/ops/overview", headers: { accept: "text/html" } });

    expect(home.statusCode).toBe(200);
    expect(home.headers["cache-control"]).toBe("no-cache");
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("text/javascript");
    expect(asset.headers["cache-control"]).toContain("immutable");
    expect(route.statusCode).toBe(200);
    expect(route.body).toContain("Chronos");
  });

  it("rejects traversal and missing non-document assets", async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "chronos-dashboard-"));
    await writeFile(path.join(root, "index.html"), "<html>Chronos</html>");
    app = Fastify();
    await registerDashboardAssets(app, root);

    const traversal = await app.inject({ method: "GET", url: "/%2e%2e/etc/passwd" });
    const missing = await app.inject({ method: "GET", url: "/assets/missing.js" });

    expect([400, 404]).toContain(traversal.statusCode);
    expect(missing.statusCode).toBe(404);
  });
});

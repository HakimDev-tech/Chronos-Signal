import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { GameEngine } from "../game-engine/index.js";
import { DashboardTicketStore } from "./dashboard.js";

const ACCESS_TOKEN = "dashboard-test-secret-" + "x".repeat(32);

describe("DashboardTicketStore", () => {
  it("issues short-lived tickets that can only be consumed once", () => {
    const tickets = new DashboardTicketStore();
    const ticket = tickets.issue();
    expect(tickets.consume(ticket)).toBe(true);
    expect(tickets.consume(ticket)).toBe(false);
  });

  it("expires tickets", () => {
    let now = 1_000;
    const tickets = new DashboardTicketStore({ ttlMs: 5_000, now: () => now });
    const ticket = tickets.issue();
    now += 5_000;
    expect(tickets.consume(ticket)).toBe(false);
  });
});

describe("dashboard authentication endpoint", () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const engines: GameEngine[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  it("requires a valid bearer token before issuing a WebSocket ticket", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    engines.push(engine);
    const app = await buildApp({ dashboard: { engine, accessToken: ACCESS_TOKEN } });
    apps.push(app);

    const denied = await app.inject({ method: "POST", url: "/dashboard/session" });
    expect(denied.statusCode).toBe(401);

    const accepted = await app.inject({
      method: "POST", url: "/dashboard/session",
      headers: { authorization: "Bearer " + ACCESS_TOKEN }
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers["cache-control"]).toContain("no-store");
    expect(accepted.json()).toMatchObject({ expiresInSeconds: 30 });
    expect(typeof accepted.json<{ ticket: string }>().ticket).toBe("string");
  });

  it("rejects invalid dashboard WebSocket tickets before upgrading", async () => {\n    const engine = new GameEngine({\n      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }\n    });\n    engines.push(engine);\n    const app = await buildApp({ dashboard: { engine, accessToken: ACCESS_TOKEN } });\n    apps.push(app);\n    const address = await app.listen({ host: "127.0.0.1", port: 0 });\n    const port = Number(new URL(address).port);\n    const response = await new Promise<string>((resolve, reject) => {\n      const socket = createConnection({ host: "127.0.0.1", port });\n      let received = "";\n      const timeout = setTimeout(() => { socket.destroy(); reject(new Error("Dashboard handshake timed out")); }, 2_000);\n      socket.on("connect", () => {\n        socket.write([\n          "GET /dashboard/stream HTTP/1.1",\n          "Host: localhost",\n          "Upgrade: websocket",\n          "Connection: Upgrade",\n          "Sec-WebSocket-Version: 13",\n          "Sec-WebSocket-Key: " + randomBytes(16).toString("base64"),\n          "Sec-WebSocket-Protocol: chronos.signal.v1, chronos.ticket.invalid",\n          "",\n          ""\n        ].join("\\r\\n"));\n      });\n      socket.on("data", (chunk) => {\n        received += chunk.toString("utf8");\n        if (received.includes("\\r\\n\\r\\n")) {\n          clearTimeout(timeout);\n          socket.destroy();\n          resolve(received);\n        }\n      });\n      socket.on("error", (error) => { clearTimeout(timeout); reject(error); });\n    });\n    expect(response.split("\\r\\n", 1)[0]).toMatch(/HTTP\\/1\\.1 401/);\n    expect(response).not.toContain("101 Switching Protocols");\n  });\n\n  it("rate-limits repeated authentication attempts from one IP", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    engines.push(engine);
    const app = await buildApp({ dashboard: { engine, accessToken: ACCESS_TOKEN } });
    apps.push(app);
    let lastStatus = 0;
    for (let index = 0; index < 11; index += 1) {
      const response = await app.inject({
        method: "POST", url: "/dashboard/session",
        headers: { authorization: "Bearer invalid-token" }
      });
      lastStatus = response.statusCode;
    }
    expect(lastStatus).toBe(429);
  });

  it("rejects weak dashboard access tokens at registration", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    engines.push(engine);
    await expect(buildApp({ dashboard: { engine, accessToken: "short" } }))
      .rejects.toThrow("at least 32 characters");
  });
});

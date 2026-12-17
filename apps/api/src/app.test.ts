import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";

describe("API application", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("returns a healthy service response", async () => {
    app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/health"
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "ok",
      service: "chronos-api"
    });
  });


  it("issues a one-time dashboard ticket only for a valid access token", async () => {
    const { GameEngine } = await import("./game-engine/index.js");
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    app = await buildApp({
      telemetry: {
        engine,
        accessToken: "dashboard-access-token-with-at-least-32-characters"
      }
    });

    const denied = await app.inject({
      method: "POST", url: "/dashboard/session",
      payload: { token: "invalid" }
    });
    expect(denied.statusCode).toBe(401);

    const accepted = await app.inject({
      method: "POST", url: "/dashboard/session",
      payload: { token: "dashboard-access-token-with-at-least-32-characters" }
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers["cache-control"]).toBe("no-store");
    expect(accepted.json()).toMatchObject({ ticket: expect.any(String), expiresAt: expect.any(Number) });
    engine.dispose();
  });

  it("does not expose an unimplemented route", async () => {
    app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/not-implemented"
    });

    expect(response.statusCode).toBe(404);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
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

  it("exposes a readiness endpoint when dependencies are available", async () => {
    app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready", service: "chronos-api" });
  });

  it("returns not-ready when PostgreSQL cannot be reached", async () => {
    const database = {
      query: async () => { throw new Error("database unavailable"); }
    } as unknown as Pool;
    app = await buildApp({ database });

    const response = await app.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: "not_ready",
      service: "chronos-api",
      dependency: "postgres"
    });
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

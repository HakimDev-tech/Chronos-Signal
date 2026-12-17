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

  it("does not expose an unimplemented route", async () => {
    app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/not-implemented"
    });

    expect(response.statusCode).toBe(404);
  });
});

import { describe, expect, it } from "vitest";
import { loadEnvironment } from "./env.js";

describe("loadEnvironment", () => {
  it("applies safe defaults when optional variables are absent", () => {
    expect(loadEnvironment({})).toEqual({
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      PORT: 3000,
      LOG_LEVEL: "info",
      GEMINI_API_KEY: undefined,
      GEMINI_MODEL: "gemini-4-hydrogen",
      GEMINI_TIMEOUT_MS: 7_000
    });
  });

  it("parses and normalizes valid values", () => {
    expect(loadEnvironment({
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "warn",
      GEMINI_API_KEY: " secret ",
      GEMINI_MODEL: "gemini-4-neon",
      GEMINI_TIMEOUT_MS: "9000"
    })).toEqual({
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: 8080,
      LOG_LEVEL: "warn",
      GEMINI_API_KEY: "secret",
      GEMINI_MODEL: "gemini-4-neon",
      GEMINI_TIMEOUT_MS: 9_000
    });
  });

  it.each([
    ["PORT", "0"],
    ["PORT", "65536"],
    ["PORT", "not-a-number"],
    ["HOST", "   "],
    ["NODE_ENV", "staging"],
    ["LOG_LEVEL", "verbose"],
    ["GEMINI_API_KEY", "   "],
    ["GEMINI_TIMEOUT_MS", "400"]
  ])("rejects invalid %s value %s", (key, value) => {
    expect(() => loadEnvironment({ [key]: value })).toThrow("Invalid environment configuration");
  });

  it("does not mutate the supplied environment object", () => {
    const source = { PORT: "4000" };
    const original = { ...source };
    loadEnvironment(source);
    expect(source).toEqual(original);
  });

  it("returns an immutable configuration object", () => {
    const environment = loadEnvironment({});
    expect(Object.isFrozen(environment)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { loadEnvironment } from "./env.js";

describe("loadEnvironment", () => {
  it("applies safe defaults when optional variables are absent", () => {
    expect(loadEnvironment({})).toEqual({
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      PORT: 3000,
      LOG_LEVEL: "info",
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
      GEMINI_TIMEOUT_MS: "9000",
      TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32),
      TWILIO_AUTH_TOKEN: " twilio-secret ",
      TWILIO_FROM_NUMBER: "+213555000001",
      TWILIO_PUBLIC_BASE_URL: "https://chronos.example.test",
      TWILIO_WEBSOCKET_URL: "wss://chronos.example.test/twilio/voice/stream",
      TWILIO_SMS_PUZZLE_CLUE: "schematic",
      DASHBOARD_ACCESS_TOKEN: "dashboard-secret-with-more-than-32-characters",
      GAME_AIRLOCK_SEQUENCE: "1973",
      GAME_POWER_CORE_ANSWER: "NOVA-7",
      GAME_NAVIGATION_ANSWER: "VECTOR B"
    })).toEqual({
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: 8080,
      LOG_LEVEL: "warn",
      GEMINI_API_KEY: "secret",
      GEMINI_MODEL: "gemini-4-neon",
      GEMINI_TIMEOUT_MS: 9_000,
      TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32),
      TWILIO_AUTH_TOKEN: "twilio-secret",
      TWILIO_FROM_NUMBER: "+213555000001",
      TWILIO_PUBLIC_BASE_URL: "https://chronos.example.test",
      TWILIO_WEBSOCKET_URL: "wss://chronos.example.test/twilio/voice/stream",
      TWILIO_SMS_PUZZLE_CLUE: "schematic",
      DASHBOARD_ACCESS_TOKEN: "dashboard-secret-with-more-than-32-characters",
      GAME_AIRLOCK_SEQUENCE: "1973",
      GAME_POWER_CORE_ANSWER: "NOVA-7",
      GAME_NAVIGATION_ANSWER: "VECTOR B"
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
    ["GEMINI_TIMEOUT_MS", "400"],
    ["TWILIO_ACCOUNT_SID", "AC123"],
    ["TWILIO_FROM_NUMBER", "0555000001"],
    ["TWILIO_PUBLIC_BASE_URL", "http://chronos.example.test"],
    ["TWILIO_WEBSOCKET_URL", "https://chronos.example.test/stream"],
    ["TWILIO_SMS_PUZZLE_CLUE", " "],
    ["DASHBOARD_ACCESS_TOKEN", "too-short"],
    ["GAME_AIRLOCK_SEQUENCE", "not-a-keypad-code"],
    ["GEMINI_API_KEY", ""]
  ])("rejects invalid %s value %s", (key, value) => {
    expect(() => loadEnvironment({ [key]: value })).toThrow("Invalid environment configuration");
  });


  it("requires complete puzzle rules when dashboard or Twilio runtime is enabled", () => {
    expect(() => loadEnvironment({
      DASHBOARD_ACCESS_TOKEN: "dashboard-secret-with-more-than-32-characters",
      GAME_AIRLOCK_SEQUENCE: "1973"
    })).toThrow("Invalid environment configuration");
    expect(() => loadEnvironment({
      TWILIO_AUTH_TOKEN: "twilio-token",
      GAME_AIRLOCK_SEQUENCE: "1973",
      GAME_POWER_CORE_ANSWER: "NOVA-7",
      GAME_NAVIGATION_ANSWER: "VECTOR B"
    })).toThrow("Invalid environment configuration");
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

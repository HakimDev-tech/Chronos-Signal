import { describe, expect, it } from "vitest";
import { loadEnvironment } from "./env.js";
import { resolveMissionIntegrationConfig } from "./integrations.js";

const base = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: "3000",
  LOG_LEVEL: "silent",
  GEMINI_API_KEY: "gemini-test-key",
  TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32),
  TWILIO_AUTH_TOKEN: "twilio-test-token",
  TWILIO_PUBLIC_BASE_URL: "https://chronos.example.test",
  TWILIO_WEBSOCKET_URL: "wss://chronos.example.test/twilio/voice/stream",
  DASHBOARD_ACCESS_TOKEN: "dashboard-test-secret-" + "x".repeat(32),
  TWILIO_FROM_NUMBER: "+213555000001"
};

describe("mission integration configuration", () => {
  it("leaves provider integrations disabled when no credentials are supplied", () => {
    expect(resolveMissionIntegrationConfig(loadEnvironment({
      NODE_ENV: "test", HOST: "127.0.0.1", PORT: "3000", LOG_LEVEL: "silent"
    }))).toBeNull();
  });

  it("fails fast when only part of the provider configuration is present", () => {
    expect(() => resolveMissionIntegrationConfig(loadEnvironment({
      NODE_ENV: "test", HOST: "127.0.0.1", PORT: "3000", LOG_LEVEL: "silent",
      GEMINI_API_KEY: "gemini-test-key"
    }))).toThrow("partially configured");
  });

  it("resolves a complete phone-number sender configuration", () => {
    expect(resolveMissionIntegrationConfig(loadEnvironment(base))).toMatchObject({
      geminiApiKey: "gemini-test-key",
      accountSid: "AC" + "a".repeat(32),
      fromNumber: "+213555000001"
    });
  });

  it("supports a Messaging Service sender but rejects ambiguous sender configuration", () => {
    const withService = { ...base, TWILIO_FROM_NUMBER: undefined, TWILIO_MESSAGING_SERVICE_SID: "MG" + "b".repeat(32) };
    const resolved = resolveMissionIntegrationConfig(loadEnvironment(withService as NodeJS.ProcessEnv));
    expect(resolved?.messagingServiceSid).toBe("MG" + "b".repeat(32));
    expect(() => resolveMissionIntegrationConfig(loadEnvironment({
      ...base, TWILIO_MESSAGING_SERVICE_SID: "MG" + "b".repeat(32)
    }))).toThrow("exactly one Twilio sender");
  });
});

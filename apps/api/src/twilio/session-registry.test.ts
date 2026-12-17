import { describe, expect, it } from "vitest";
import { TwilioSessionRegistry } from "./session-registry.js";

describe("TwilioSessionRegistry", () => {
  it("correlates one active call by CallSid, session ID and phone pair", () => {
    const registry = new TwilioSessionRegistry();
    const binding = {
      callSid: "CA-call-1", sessionId: "session-1",
      playerNumber: "+213555000001", twilioNumber: "+15005550006"
    };
    expect(registry.register(binding)).toBe(true);
    expect(registry.getByCallSid(binding.callSid)).toMatchObject(binding);
    expect(registry.getBySessionId(binding.sessionId)).toMatchObject(binding);
    expect(registry.getByPhonePair(binding.playerNumber, binding.twilioNumber)).toMatchObject(binding);
  });

  it("rejects duplicate active phone pairs and duplicate identifiers", () => {
    const registry = new TwilioSessionRegistry();
    expect(registry.register({
      callSid: "CA-call-1", sessionId: "session-1",
      playerNumber: "+213555000001", twilioNumber: "+15005550006"
    })).toBe(true);
    expect(registry.register({
      callSid: "CA-call-2", sessionId: "session-2",
      playerNumber: "+213555000001", twilioNumber: "+15005550006"
    })).toBe(false);
    expect(registry.register({
      callSid: "CA-call-1", sessionId: "session-3",
      playerNumber: "+213555000002", twilioNumber: "+15005550006"
    })).toBe(false);
  });

  it("removes all correlation indexes when a call ends", () => {
    const registry = new TwilioSessionRegistry();
    registry.register({
      callSid: "CA-call-1", sessionId: "session-1",
      playerNumber: "+213555000001", twilioNumber: "+15005550006"
    });
    registry.unregister("CA-call-1");
    expect(registry.getByCallSid("CA-call-1")).toBeNull();
    expect(registry.getBySessionId("session-1")).toBeNull();
    expect(registry.getByPhonePair("+213555000001", "+15005550006")).toBeNull();
  });

  it("expires abandoned call bindings after the configured TTL", () => {
    let now = 1_000;
    const registry = new TwilioSessionRegistry({ ttlMs: 60_000, now: () => now });
    registry.register({
      callSid: "CA-call-1", sessionId: "session-1",
      playerNumber: "+213555000001", twilioNumber: "+15005550006"
    });
    now += 60_000;
    expect(registry.getByCallSid("CA-call-1")).toBeNull();
  });

  it("rejects non-E.164 phone numbers", () => {
    const registry = new TwilioSessionRegistry();
    expect(registry.register({
      callSid: "CA-call-1", sessionId: "session-1",
      playerNumber: "0555000001", twilioNumber: "+15005550006"
    })).toBe(false);
  });
});

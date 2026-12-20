import { describe, expect, it, vi } from "vitest";
import { GameEngine } from "../game-engine/index.js";
import { GeminiDialogue } from "./dialogue.js";
import { createGeminiVoiceHandlers } from "./voice-handlers.js";

function eventStream(text: string): Response {
  const payload = `event: step.delta\ndata: ${JSON.stringify({ delta: { type: "text", text } })}\n\n`;
  return new Response(payload, { headers: { "content-type": "text/event-stream" } });
}

describe("Gemini voice handlers", () => {
  it("delivers the briefing before starting the authoritative mission clock", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "fixture", navigationAnswer: "fixture" },
      createId: () => "voice-session"
    });
    const dialogue = new GeminiDialogue({
      apiKey: "test-key",
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(eventStream("I'm Elias. The station is losing power."))
    });
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("voice-session", "en");
      await handlers.onLanguageSelected?.({
        sessionId: "voice-session", callSid: "CA123", language: "en", sendText
      });
      const snapshot = await engine.getSession("voice-session");
      expect(snapshot?.status).toBe("puzzle_1");
      expect(snapshot?.remainingMs).toBeGreaterThan(0);
      expect(sendText).toHaveBeenLastCalledWith("The station is losing power.", true);
    } finally {
      engine.dispose();
    }
  });

  it("reinitializes Gemini dialogue after a relay reconnect or process replacement", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "fixture", navigationAnswer: "fixture" },
      createId: () => "resumed-voice-session"
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(eventStream("I am back on the line and ready to continue."));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("resumed-voice-session", "en");
      await engine.startMission("resumed-voice-session");

      await handlers.onSessionConnected?.({
        sessionId: "resumed-voice-session",
        callSid: "CA-RECONNECTED"
      });
      await handlers.onPrompt?.({
        sessionId: "resumed-voice-session",
        callSid: "CA-RECONNECTED",
        text: "Elias, can you hear me?",
        language: "en-US",
        sendText
      });

      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(sendText).toHaveBeenLastCalledWith("I am back on the line. We need to continue.", true);
      expect((await engine.getSession("resumed-voice-session"))?.status).toBe("puzzle_1");
    } finally {
      engine.dispose();
    }
  });

  it("does not expose a model tool surface that can mutate game state", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "fixture", navigationAnswer: "fixture" },
      createId: () => "no-tools-session"
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(eventStream("Copy that."));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("no-tools-session", "en");
      await handlers.onLanguageSelected?.({
        sessionId: "no-tools-session", callSid: "CA456", language: "en", sendText
      });
      const request = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
      expect(request.tools).toBeUndefined();
      expect((await engine.getSession("no-tools-session"))?.status).toBe("puzzle_1");
    } finally {
      engine.dispose();
    }
  });
  it("validates spoken navigation in the Game Engine before allowing victory dialogue", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "CORE-OK", navigationAnswer: "VECTOR B" },
      createId: () => "navigation-session"
    });
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eventStream("The station is ready."))
      .mockResolvedValueOnce(eventStream("We made it. The station is safe."));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("navigation-session", "en");
      await handlers.onLanguageSelected?.({
        sessionId: "navigation-session", callSid: "CA789", language: "en", sendText
      });
      for (const digit of "1973") await engine.submitDtmf("navigation-session", digit);
      await engine.submitSms("navigation-session", "CORE-OK");
      await handlers.onPrompt?.({
        sessionId: "navigation-session", callSid: "CA789",
        text: "VECTOR B", language: "en-US", sendText
      });
      expect((await engine.getSession("navigation-session"))?.status).toBe("won");
      const victoryRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
      expect(victoryRequest.system_instruction).toContain("status=won");
    } finally {
      engine.dispose();
    }
  });

});


describe("localized mission dialogue", () => {
  it.each(["en", "fr"] as const)("starts the %s briefing with the correct keypad clue", async (language) => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VEGA" },
      createId: () => "localized-voice"
    });
    const dialogue = {
      beginSession: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn(),
      endSession: vi.fn()
    } as unknown as GeminiDialogue;
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("localized-voice", language);
      await handlers.onLanguageSelected?.({
        sessionId: "localized-voice", callSid: "CA-LOCAL", language, sendText
      });
      const opening = vi.mocked(dialogue.beginSession).mock.calls[0]?.[0];
      expect(opening?.openingPrompt).toContain(language === "en" ? "OXYGEN, AIRLOCK" : "OXYGENE, SAS");
      expect(opening?.context.facts?.join(" ")).toContain("Chronos-7");
      expect((await engine.getSession("localized-voice"))?.status).toBe("puzzle_1");
    } finally {
      engine.dispose();
    }
  });

  it("passes a backend-rejected navigation choice to Elias without exposing the accepted beacon", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VEGA" },
      createId: () => "navigation-rejected"
    });
    const dialogue = {
      beginSession: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn(),
      endSession: vi.fn()
    } as unknown as GeminiDialogue;
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("navigation-rejected", "en");
      await engine.startMission("navigation-rejected");
      for (const digit of "1973") await engine.submitDtmf("navigation-rejected", digit);
      await engine.submitSms("navigation-rejected", "NOVA-7");
      await handlers.onPrompt?.({
        sessionId: "navigation-rejected", callSid: "CA-LOCAL",
        text: "ORION", language: "en", sendText
      });
      const response = vi.mocked(dialogue.respond).mock.calls[0]?.[0];
      expect(response?.context.status).toBe("puzzle_3");
      expect(response?.context.lastValidation).toBe("incorrect");
      expect(response?.context.facts?.join(" ")).not.toContain("VEGA");
    } finally {
      engine.dispose();
    }
  });

  it("uses a deterministic French terminal line after a disconnected mission", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VEGA" },
      createId: () => "mission-disconnected"
    });
    const dialogue = {
      beginSession: vi.fn().mockResolvedValue(undefined),
      respond: vi.fn().mockResolvedValue(undefined),
      interrupt: vi.fn(),
      endSession: vi.fn()
    } as unknown as GeminiDialogue;
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("mission-disconnected", "fr");
      await engine.startMission("mission-disconnected");
      await engine.disconnect("mission-disconnected");
      await handlers.onPrompt?.({
        sessionId: "mission-disconnected", callSid: "CA-LOCAL",
        text: "Tu m'entends ?", language: "fr", sendText
      });
      expect(sendText).toHaveBeenCalledWith(
        "La liaison avec le sol est coupee. Je ne peux pas terminer le sauvetage sans tes indications.",
        true
      );
      expect(dialogue.respond).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  });
});

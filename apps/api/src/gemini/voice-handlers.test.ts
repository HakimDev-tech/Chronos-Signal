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
      rules: { airlockSequence: "fixture", powerCoreAnswer: "fixture", navigationAnswer: "fixture" },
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
      expect(sendText).toHaveBeenLastCalledWith("I'm Elias. The station is losing power.", true);
    } finally {
      engine.dispose();
    }
  });

  it("does not expose a model tool surface that can mutate game state", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "fixture", powerCoreAnswer: "fixture", navigationAnswer: "fixture" },
      createId: () => "no-tools-session"
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(eventStream("Copy that."));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const handlers = createGeminiVoiceHandlers({ engine, dialogue });
    const sendText = vi.fn();
    try {
      await engine.createSession();
      await engine.selectLanguage("no-tools-session", "en");
      await engine.startMission("no-tools-session");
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
});

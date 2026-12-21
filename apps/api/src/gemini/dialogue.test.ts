import { describe, expect, it, vi } from "vitest";
import { GeminiDialogue } from "./dialogue.js";

function streamResponse(events: unknown[], status = 200): Response {
  const body = events.map((event) => `event: step.delta\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

describe("GeminiDialogue", () => {
  it("streams speech and keeps conversation history isolated per session", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(streamResponse([
        { delta: { type: "text", content: { type: "text", text: "Elias here. " } } },
        { delta: { type: "text", content: { type: "text", text: "We have a problem." } } }
      ]))
      .mockResolvedValueOnce(streamResponse([
        { delta: { type: "text", content: { type: "text", text: "Copy that. " } } },
        { delta: { type: "text", content: { type: "text", text: "What do you see?" } } }
      ]));
    const telemetry = vi.fn();
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher, onTelemetry: telemetry });
    const sendText = vi.fn();

    await dialogue.beginSession({
      sessionId: "session-a", language: "en",
      context: {
        status: "briefing", remainingMs: null,
        objective: "Introduce the emergency and ask for help.",
        facts: ["Chronos-7 main power bus is offline."],
        hint: "Do not reveal the keypad code.",
        lastValidation: "none"
      },
      openingPrompt: "Begin the Chronos-7 emergency briefing.",
      sendText
    });
    await dialogue.respond({
      sessionId: "session-a", language: "en",
      context: { status: "puzzle_1", remainingMs: 150_000 },
      playerText: "I can see the airlock panel.", sendText
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstRequest = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    const secondRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(firstRequest.model).toBe("gemini-4-hydrogen");
    expect(firstRequest.store).toBe(false);
    expect(firstRequest.system_instruction).toContain("Speak only in English");
    expect(firstRequest.system_instruction).toContain("Current objective: Introduce the emergency");
    expect(firstRequest.system_instruction).toContain("Chronos-7 main power bus is offline");
    expect(firstRequest.system_instruction).toContain("Do not reveal the keypad code");
    expect(firstRequest.input).toContain("Begin the Chronos-7 emergency briefing.");
    expect(secondRequest.input).toContain("ELIAS: Elias here. We have a problem.");
    expect(secondRequest.input).toContain("OPERATOR: I can see the airlock panel.");
    expect(sendText).toHaveBeenCalledWith("Elias here. ", false);
    expect(sendText).toHaveBeenLastCalledWith("What do you see?", true);
    expect(telemetry.mock.calls.map(([event]) => event.type)).toContain("ai_request_completed");
    const completed = telemetry.mock.calls.find(([event]) => event.type === "ai_request_completed")?.[0];
    expect(completed?.details.durationMs).toEqual(expect.any(Number));
    expect(completed?.details.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("uses French instructions and does not share history across sessions", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(streamResponse([{ delta: { type: "text", content: { type: "text", text: "Je suis Elias." } } }]))
      .mockResolvedValueOnce(streamResponse([{ delta: { type: "text", content: { type: "text", text: "Je ne sais pas." } } }]));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const sendText = vi.fn();
    await dialogue.beginSession({
      sessionId: "fr-session", language: "fr",
      context: { status: "briefing", remainingMs: null }, sendText
    });
    await dialogue.beginSession({
      sessionId: "en-session", language: "en",
      context: { status: "briefing", remainingMs: null }, sendText
    });
    const secondRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(secondRequest.input).not.toContain("Je suis Elias.");
  });

  it("does not add interrupted output to conversation history", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(() => new Promise((resolve) => { resolveFetch = resolve; }));
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const sendText = vi.fn();
    const start = dialogue.beginSession({
      sessionId: "cancel-session", language: "en",
      context: { status: "briefing", remainingMs: null }, sendText
    });
    await Promise.resolve();
    dialogue.interrupt("cancel-session");
    resolveFetch(streamResponse([{ delta: { type: "text", content: { type: "text", text: "stale output" } } }]));
    await start;
    expect(sendText).not.toHaveBeenCalled();
  });

  it("cancels an in-flight generation when a relay reconnect resumes the session", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller; }
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
    );
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const sendText = vi.fn();
    const pending = dialogue.beginSession({
      sessionId: "reconnect-session",
      language: "en",
      context: { status: "briefing", remainingMs: null },
      sendText
    });

    await Promise.resolve();
    await Promise.resolve();
    dialogue.resumeSession({ sessionId: "reconnect-session", language: "en" });
    const staleEvent = JSON.stringify({ delta: { type: "text", content: { type: "text", text: "Stale reconnect speech." } } });
    streamController.enqueue(new TextEncoder().encode(`data: ${staleEvent}\n\n`));
    streamController.close();
    await pending;

    expect(sendText).not.toHaveBeenCalled();
  });

  it("does not emit buffered SSE speech after interruption", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller; }
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
    );
    const dialogue = new GeminiDialogue({ apiKey: "test-key", fetcher });
    const sendText = vi.fn();
    const pending = dialogue.beginSession({
      sessionId: "stream-interrupt-session",
      language: "en",
      context: { status: "briefing", remainingMs: null },
      sendText
    });

    await Promise.resolve();
    await Promise.resolve();
    // The response is already available; only its body is delayed. This covers
    // the race where cancellation cannot retract bytes already buffered by fetch.
    dialogue.interrupt("stream-interrupt-session");
    streamController.enqueue(new TextEncoder().encode("data: {\"delta\":{\"type\":\"text\",\"text\":\"Stale speech must never be played.\"}}\n\n"));
    streamController.close();
    await pending;

    expect(sendText).not.toHaveBeenCalled();
  });

  it("aborts a Gemini request when the provider exceeds the configured timeout", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
      }));
      const telemetry = vi.fn();
      const dialogue = new GeminiDialogue({
        apiKey: "test-key",
        timeoutMs: 500,
        fetcher,
        onTelemetry: telemetry
      });
      const pending = dialogue.beginSession({
        sessionId: "timeout-session",
        language: "en",
        context: { status: "briefing", remainingMs: null },
        sendText: vi.fn()
      });
      const rejection = expect(pending).rejects.toThrow();

      await vi.advanceTimersByTimeAsync(500);
      await rejection;
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(telemetry.mock.calls.map(([event]) => event.type)).toContain("ai_request_failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed on provider errors", async () => {
    const dialogue = new GeminiDialogue({
      apiKey: "test-key",
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 503 }))
    });
    await expect(dialogue.beginSession({
      sessionId: "error-session", language: "en",
      context: { status: "briefing", remainingMs: null }, sendText: vi.fn()
    })).rejects.toThrow("HTTP 503");
  });
});

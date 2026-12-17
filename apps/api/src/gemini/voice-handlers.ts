import type { GameEngine } from "../game-engine/index.js";
import type { Language } from "../game-engine/types.js";
import type { TwilioVoiceOptions } from "../routes/twilio-voice.js";
import { GeminiDialogue, type DialogueContext } from "./dialogue.js";

function fallback(language: Language): string {
  return language === "fr"
    ? "Je suis toujours là. La liaison est instable, mais nous devons continuer. Dis-moi ce que tu vois."
    : "I'm still here. The connection is unstable, but we need to keep moving. Tell me what you can see.";
}

export function createGeminiVoiceHandlers(input: {
  readonly engine: GameEngine;
  readonly dialogue: GeminiDialogue;
}): Pick<TwilioVoiceOptions, "onLanguageSelected" | "onPrompt" | "onInterrupt" | "onSessionEnded"> {
  return {
    onLanguageSelected: async ({ sessionId, language, sendText }) => {
      const snapshot = await input.engine.getSession(sessionId);
      if (!snapshot || snapshot.status !== "briefing") return;
      const context: DialogueContext = { status: snapshot.status, remainingMs: snapshot.remainingMs };
      try {
        await input.dialogue.beginSession({ sessionId, language, context, sendText });
      } catch {
        sendText(fallback(language), true);
      }
      // The mission clock starts after the pre-mission briefing has been generated.
      await input.engine.startMission(sessionId);
    },
    onPrompt: async ({ sessionId, text, sendText }) => {
      let snapshot = await input.engine.getSession(sessionId);
      if (!snapshot || !snapshot.language) return;
      const language = snapshot.language;
      let navigationAccepted = false;
      if (snapshot.status === "puzzle_3") {
        const result = await input.engine.submitNavigation(sessionId, text);
        if (result.session) snapshot = result.session;
        navigationAccepted = result.accepted && snapshot.status === "won";
      }
      if (!["puzzle_1", "puzzle_2", "puzzle_3"].includes(snapshot.status) && !navigationAccepted) return;
      try {
        await input.dialogue.respond({
          sessionId,
          language,
          context: { status: snapshot.status, remainingMs: snapshot.remainingMs },
          playerText: text,
          sendText
        });
      } catch {
        sendText(fallback(language), true);
      }
    },
    onInterrupt: ({ sessionId }) => {
      input.dialogue.interrupt(sessionId);
    },
    onSessionEnded: ({ sessionId }) => {
      input.dialogue.endSession(sessionId);
    }
  };
}

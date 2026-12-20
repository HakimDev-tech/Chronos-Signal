import type { GameEngine } from "../game-engine/index.js";
import type { Language } from "../game-engine/types.js";
import type { TwilioVoiceOptions } from "../routes/twilio-voice.js";
import { createMissionDialogueContext, MISSION_CONTENT } from "../mission/content.js";
import { GeminiDialogue } from "./dialogue.js";

function fallback(language: Language): string {
  return language === "fr"
    ? "Je suis toujours la. La liaison est instable, mais nous devons continuer. Dis-moi ce que tu vois."
    : "I'm still here. The connection is unstable, but we need to keep moving. Tell me what you can see.";
}

export function createGeminiVoiceHandlers(input: {
  readonly engine: GameEngine;
  readonly dialogue: GeminiDialogue;
}): Pick<TwilioVoiceOptions, "onLanguageSelected" | "onPrompt" | "onInterrupt" | "onSessionConnected" | "onSessionEnded"> {
  return {
    onSessionConnected: async ({ sessionId }) => {
      let snapshot = await input.engine.getSession(sessionId);
      if (!snapshot?.language || snapshot.status === "closed" || snapshot.status === "lost") return;
      // If the process disappeared after language selection but before the
      // briefing completed, resume the authoritative mission rather than leave
      // the call stranded in the pre-mission briefing state.
      if (snapshot.status === "briefing") {
        await input.engine.startMission(sessionId);
        snapshot = await input.engine.getSession(sessionId);
      }
      if (snapshot?.language && snapshot.status !== "closed" && snapshot.status !== "lost") {
        input.dialogue.resumeSession({ sessionId, language: snapshot.language });
      }
    },
    onLanguageSelected: async ({ sessionId, language, sendText }) => {
      const snapshot = await input.engine.getSession(sessionId);
      if (!snapshot || snapshot.status !== "briefing") return;
      const context = createMissionDialogueContext(language, snapshot.status, snapshot.remainingMs);
      try {
        await input.dialogue.beginSession({
          sessionId,
          language,
          context,
          openingPrompt: MISSION_CONTENT[language].openingPrompt,
          sendText
        });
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

      if (snapshot.status === "lost") {
        const line = snapshot.terminalReason === "disconnected"
          ? MISSION_CONTENT[language].disconnectedMessage
          : MISSION_CONTENT[language].timeoutMessage;
        sendText(line, true);
        return;
      }
      if (snapshot.status === "closed") {
        sendText(MISSION_CONTENT[language].disconnectedMessage, true);
        return;
      }

      let lastValidation: "none" | "incorrect" | "accepted" = "none";
      if (snapshot.status === "puzzle_3") {
        const result = await input.engine.submitNavigation(sessionId, text);
        if (!result.session) return;
        snapshot = result.session;
        lastValidation = result.accepted ? "accepted" : "incorrect";
        if (snapshot.status === "lost" || snapshot.status === "closed") {
          const line = snapshot.status === "closed" || snapshot.terminalReason === "disconnected"
            ? MISSION_CONTENT[language].disconnectedMessage
            : MISSION_CONTENT[language].timeoutMessage;
          sendText(line, true);
          return;
        }
      }

      if (!["puzzle_1", "puzzle_2", "puzzle_3", "won"].includes(snapshot.status)) return;
      const context = createMissionDialogueContext(
        language,
        snapshot.status,
        snapshot.remainingMs,
        lastValidation
      );
      try {
        await input.dialogue.respond({
          sessionId,
          language,
          context,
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

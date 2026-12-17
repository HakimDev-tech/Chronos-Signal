import { describe, expect, it } from "vitest";
import { MISSION_CONTENT, PRODUCTION_GAME_RULES, createMissionDialogueContext } from "./content.js";

describe("production bilingual mission content", () => {
  it("derives the localized DTMF sequences from the spoken keypad labels", () => {
    const englishLabels = ["OXYGEN", "AIRLOCK", "POWER", "CREW"];
    const frenchLabels = ["OXYGENE", "SAS", "ENERGIE", "EQUIPE"];
    expect(englishLabels.map((label) => label.length).join("")).toBe(PRODUCTION_GAME_RULES.airlockSequenceByLanguage?.en);
    expect(frenchLabels.map((label) => label.length).join("")).toBe(PRODUCTION_GAME_RULES.airlockSequenceByLanguage?.fr);
  });

  it("defines a readable, unambiguous electrical schematic for both languages", () => {
    for (const language of ["en", "fr"] as const) {
      const clue = MISSION_CONTENT[language].smsClue;
      expect(clue).toContain("K2");
      expect(clue).toContain("K3");
      expect(clue).toMatch(/OPEN|OUVERT/);
      expect(clue.length).toBeLessThanOrEqual(1_600);
      expect(MISSION_CONTENT[language].smsAccepted).toContain("VEGA");
      expect(MISSION_CONTENT[language].smsRejected.length).toBeGreaterThan(20);
    }
    expect(PRODUCTION_GAME_RULES.powerCoreAnswer).toBe("K2");
  });

  it("keeps accepted answers out of Gemini's mission context", () => {
    const englishAirlock = createMissionDialogueContext("en", "puzzle_1", 120_000);
    const frenchAirlock = createMissionDialogueContext("fr", "puzzle_1", 120_000);
    const power = createMissionDialogueContext("en", "puzzle_2", 80_000);
    const navigation = createMissionDialogueContext("en", "puzzle_3", 40_000);

    expect(JSON.stringify(englishAirlock)).not.toContain("6754");
    expect(JSON.stringify(frenchAirlock)).not.toContain("7376");
    expect(JSON.stringify(power)).not.toContain("K2");
    expect(JSON.stringify(navigation)).not.toContain("VEGA");
  });

  it("provides complete opening and terminal lines in both languages", () => {
    for (const language of ["en", "fr"] as const) {
      const content = MISSION_CONTENT[language];
      expect(content.openingPrompt.length).toBeGreaterThan(100);
      expect(content.dtmfRetry.length).toBeGreaterThan(10);
      expect(content.smsFallbackSpeech.length).toBeGreaterThan(50);
      expect(content.timeoutMessage.length).toBeGreaterThan(10);
      expect(content.smsLinkFailureMessage.length).toBeGreaterThan(20);
      expect(content.disconnectedMessage.length).toBeGreaterThan(10);
      expect(content.objectives.briefing).toBeTruthy();
      expect(content.objectives.won).toBeTruthy();
      expect(content.objectives.lost).toBeTruthy();
    }
  });
});

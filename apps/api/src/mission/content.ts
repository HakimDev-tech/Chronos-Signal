import type { GameRules, Language, SessionStatus } from "../game-engine/types.js";

export interface MissionDialogueContext {
  readonly status: SessionStatus;
  readonly remainingMs: number | null;
  readonly objective: string;
  readonly facts: readonly string[];
  readonly hint: string | null;
  readonly lastValidation: "none" | "incorrect" | "accepted";
}

export interface MissionLanguageContent {
  readonly openingPrompt: string;
  readonly smsClue: string;
  readonly smsAccepted: string;
  readonly smsRejected: string;
  readonly smsFallbackSpeech: string;
  readonly dtmfRetry: string;
  readonly timeoutMessage: string;
  readonly disconnectedMessage: string;
  readonly smsLinkFailureMessage: string;
  readonly commonFacts: readonly string[];
  readonly objectives: Partial<Record<SessionStatus, string>>;
  readonly facts: Partial<Record<SessionStatus, readonly string[]>>;
  readonly hints: Partial<Record<SessionStatus, string>>;
}

export const PRODUCTION_GAME_RULES: GameRules = Object.freeze({
  airlockSequence: "6754",
  airlockSequenceByLanguage: Object.freeze({
    en: "6754",
    fr: "7376"
  }),
  powerCoreAnswer: "K2",
  navigationAnswer: "VEGA"
});

export const MISSION_CONTENT: Readonly<Record<Language, MissionLanguageContent>> = Object.freeze({
  en: Object.freeze({
    openingPrompt: [
      "You are Elias Voss, flight engineer aboard the Chronos-7 orbital station.",
      "Deliver a concise two-sentence briefing: a micrometeoroid strike has disabled the main power bus and life support is running on reserve; the ground operator must guide you through an airlock override, a power relay repair, and a safe navigation choice.",
      "Introduce the airlock keypad labels in this exact order: OXYGEN, AIRLOCK, POWER, CREW. Each keypad digit is the number of letters in its matching label. Ask the operator to enter the four digits using the telephone keypad. Never calculate or reveal the code."
    ].join(" "),
    smsClue: [
      "CHRONOS-7 / POWER SCHEMATIC",
      "MAIN BUS -- FUSE A [OK] -- RELAY K2 [OPEN] --> LIFE SUPPORT",
      "AUX BUS  -- RELAY K3 [CLOSED] --> BACKUP BUS",
      "Which relay must be CLOSED to reconnect MAIN BUS to LIFE SUPPORT?",
      "Reply with the relay ID only."
    ].join("\n"),
    smsAccepted: "Relay accepted. Life support is back. NAV CHART: required approach 040 degrees. ORION 315 degrees / DEBRIS. VEGA 040 degrees / CLEAR. LYRA 180 degrees / POWER ANOMALY. Which beacon matches 040 degrees and the clear corridor? Say its name.",
    smsRejected: "Not quite. Trace MAIN BUS to LIFE SUPPORT and identify the open relay on that path. Reply with its ID.",
    smsFallbackSpeech: "Text delivery failed, so I will read the schematic. MAIN BUS runs through FUSE A, marked OK, then RELAY K2, marked OPEN, then LIFE SUPPORT. AUX BUS runs through RELAY K3, marked CLOSED, to BACKUP BUS. Which relay must be closed? Text me its ID.",
    dtmfRetry: "That sequence did not match the panel. Check the four labels and try again.",
    timeoutMessage: "The reserve has run out. I have lost life support. Mission failed.",
    disconnectedMessage: "The ground connection is gone. I cannot complete the rescue without your guidance.",
    smsLinkFailureMessage: "I cannot match your number to this mission. The communications channel has failed. I have to abort the rescue.",
    commonFacts: [
      "The station is Chronos-7 in low Earth orbit.",
      "Elias Voss is the station flight engineer; the caller is the ground operator and cannot directly operate station controls.",
      "A micrometeoroid strike disabled the main power bus.",
      "The mission deadline is 165 seconds and starts after the briefing finishes."
    ],
    objectives: {
      briefing: "Establish the emergency and guide the operator into the first keypad challenge.",
      puzzle_1: "Help the operator infer the four-digit airlock override from the keypad labels, without stating the code.",
      puzzle_2: "Help the operator interpret the SMS schematic and identify the open relay on the main power path, without naming its ID.",
      puzzle_3: "Help the operator match the required 040-degree approach bearing to the navigation chart, without naming the beacon.",
      won: "The backend has confirmed mission success. Give a concise, relieved confirmation.",
      lost: "The backend has confirmed mission failure. Do not imply the station was rescued.",
      closed: "The call has ended. Do not imply that the mission was completed."
    },
    facts: {
      puzzle_1: [
        "The keypad labels appear in this order: OXYGEN, AIRLOCK, POWER, CREW.",
        "Each of the four digits is the letter count of the corresponding label, in order."
      ],
      puzzle_2: [
        "The operator receives an electrical schematic by SMS.",
        "The schematic contains a main-bus path to life support interrupted by one open relay, plus a separate closed auxiliary backup path.",
        "The operator must identify the open relay on the main-bus path; do not state or guess the relay identifier."
      ],
      puzzle_3: [
        "The flight plan requires a 040-degree approach bearing.",
        "A navigation chart is sent by SMS after power is restored.",
        "The flight plan requires a 040-degree approach. The operator must match that bearing to the clear corridor on the chart; do not state the beacon name."
      ],
      won: ["The Game Engine has confirmed all three puzzles and mission success."],
      lost: ["The Game Engine has confirmed that the mission deadline expired or the connection was lost."]
    },
    hints: {
      puzzle_1: "Count the letters in each label separately. Preserve the displayed order; each count becomes one keypad digit.",
      puzzle_2: "Follow the MAIN BUS line all the way to LIFE SUPPORT. The relay marked OPEN on that path is the one that must be closed.",
      puzzle_3: "Compare the required 040-degree bearing with the three headings. Ignore the beacon near debris and the one near the power anomaly."
    }
  }),
  fr: Object.freeze({
    openingPrompt: [
      "Tu es Elias Voss, ingenieur de vol a bord de la station orbitale Chronos-7.",
      "Presente un briefing concis en deux phrases : un impact de micrometeorite a coupe le bus electrique principal et le systeme de survie fonctionne sur reserve ; l'operateur au sol doit te guider pour forcer le sas, retablir l'alimentation puis choisir une route de navigation sure.",
      "Presente les quatre libelles du clavier dans cet ordre exact : OXYGENE, SAS, ENERGIE, EQUIPE. Chaque chiffre correspond au nombre de lettres du libelle associe. Demande a l'operateur de saisir les quatre chiffres sur son clavier telephonique. Ne calcule jamais et ne revele jamais le code."
    ].join(" "),
    smsClue: [
      "CHRONOS-7 / SCHEMA ALIMENTATION",
      "BUS PRINCIPAL -- FUSIBLE A [OK] -- RELAIS K2 [OUVERT] --> SYSTEME DE SURVIE",
      "BUS AUXILIAIRE -- RELAIS K3 [FERME] --> BUS SECOURS",
      "Quel relais faut-il FERMER pour reconnecter le BUS PRINCIPAL au SYSTEME DE SURVIE ?",
      "Reponds uniquement avec l'identifiant du relais."
    ].join("\n"),
    smsAccepted: "Relais valide. Le systeme de survie est retabli. CARTE NAV : cap requis 040 degres. ORION 315 degres / DEBRIS. VEGA 040 degres / LIBRE. LYRA 180 degres / ANOMALIE ELECTRIQUE. Quel balisage correspond au cap 040 et au couloir libre ? Dis son nom.",
    smsRejected: "Pas encore. Suis le BUS PRINCIPAL jusqu'au SYSTEME DE SURVIE et repere le relais ouvert sur ce trajet. Reponds avec son identifiant.",
    smsFallbackSpeech: "Le SMS n'est pas parti, je te lis le schema. BUS PRINCIPAL : FUSIBLE A marque OK, puis RELAIS K2 marque OUVERT, puis SYSTEME DE SURVIE. BUS AUXILIAIRE : RELAIS K3 marque FERME vers BUS SECOURS. Quel relais faut-il fermer ? Envoie son identifiant par SMS.",
    dtmfRetry: "Cette sequence ne correspond pas au clavier. Verifie les quatre libelles et recommence.",
    timeoutMessage: "La reserve est epuisee. J'ai perdu le systeme de survie. Mission echouee.",
    disconnectedMessage: "La liaison avec le sol est coupee. Je ne peux pas terminer le sauvetage sans tes indications.",
    smsLinkFailureMessage: "Je ne peux pas associer ton numero a cette mission. Le canal de communication est en panne. Je dois interrompre le sauvetage.",
    commonFacts: [
      "La station Chronos-7 est en orbite basse terrestre.",
      "Elias Voss est l'ingenieur de vol ; l'appelant est l'operateur au sol et ne peut pas manipuler directement les commandes de la station.",
      "Un impact de micrometeorite a coupe le bus electrique principal.",
      "Le compte a rebours de mission dure 165 secondes et commence apres le briefing."
    ],
    objectives: {
      briefing: "Expliquer l'urgence et guider l'operateur vers le premier defi du clavier.",
      puzzle_1: "Aider l'operateur a deduire le code du sas a partir des libelles, sans donner le code.",
      puzzle_2: "Aider l'operateur a lire le schema SMS et a identifier le relais ouvert sur le circuit principal, sans nommer son identifiant.",
      puzzle_3: "Aider l'operateur a faire correspondre le cap requis de 040 degres avec la carte de navigation, sans nommer le balisage.",
      won: "Le backend a confirme la reussite de la mission. Confirmer brievement avec soulagement.",
      lost: "Le backend a confirme l'echec de la mission. Ne jamais pretendre que la station a ete sauvee.",
      closed: "L'appel est termine. Ne jamais pretendre que la mission est accomplie."
    },
    facts: {
      puzzle_1: [
        "Les libelles du clavier apparaissent dans cet ordre : OXYGENE, SAS, ENERGIE, EQUIPE.",
        "Chacun des quatre chiffres correspond au nombre de lettres du libelle associe, dans cet ordre."
      ],
      puzzle_2: [
        "L'operateur recoit un schema electrique par SMS.",
        "Le schema montre un trajet du bus principal vers le systeme de survie interrompu par un relais ouvert, ainsi qu'un circuit auxiliaire de secours ferme.",
        "L'operateur doit identifier le relais ouvert sur le trajet principal ; ne donne jamais son identifiant."
      ],
      puzzle_3: [
        "Le plan de vol exige un cap d'approche de 040 degres.",
        "Une carte de navigation est envoyee par SMS apres le retablissement du courant.",
        "Le plan de vol exige un cap d'approche de 040 degres. L'operateur doit faire correspondre ce cap au couloir libre de la carte ; ne donne pas le nom du balisage."
      ],
      won: ["Le Game Engine a confirme la resolution des trois enigmes et la reussite de la mission."],
      lost: ["Le Game Engine a confirme que le delai est expire ou que la liaison est perdue."]
    },
    hints: {
      puzzle_1: "Compte les lettres de chaque libelle separement. Respecte l'ordre affiche ; chaque total donne un chiffre du clavier.",
      puzzle_2: "Suis la ligne BUS PRINCIPAL jusqu'au SYSTEME SURVIE. Le relais indique OUVERT sur ce trajet est celui qu'il faut fermer.",
      puzzle_3: "Compare le cap requis de 040 degres aux trois directions. Evite le balisage pres des debris et celui pres de l'anomalie electrique."
    }
  })
});

export function createMissionDialogueContext(
  language: Language,
  status: SessionStatus,
  remainingMs: number | null,
  lastValidation: "none" | "incorrect" | "accepted" = "none"
): MissionDialogueContext {
  const content = MISSION_CONTENT[language];
  return {
    status,
    remainingMs,
    objective: content.objectives[status] ?? content.objectives.briefing ?? "Continue the mission safely.",
    facts: [...content.commonFacts, ...(content.facts[status] ?? [])],
    hint: content.hints[status] ?? null,
    lastValidation
  };
}

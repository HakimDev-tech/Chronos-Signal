export const MISSION_DURATION_MS = 165_000;

export type Language = "en" | "fr";

export type SessionStatus =
  | "created"
  | "briefing"
  | "puzzle_1"
  | "puzzle_2"
  | "puzzle_3"
  | "won"
  | "lost"
  | "closed";

export type TerminalReason = "timeout" | "disconnected" | "abandoned";

export interface GameRules {
  /** Exact DTMF sequence. Only DTMF characters 0-9, * and # are allowed. */
  readonly airlockSequence: string;
  /** Optional language-specific overrides; the default sequence remains the fallback. */
  readonly airlockSequenceByLanguage?: Partial<Record<Language, string>>;
  /** Exact SMS answer. Comparison is case-insensitive and whitespace-normalized. */
  readonly powerCoreAnswer: string;
  /** Exact navigation decision, e.g. a named route or maneuver. */
  readonly navigationAnswer: string;
}

export interface PuzzleProgress {
  readonly airlockInput: string;
  readonly powerCoreSolved: boolean;
  readonly navigationSolved: boolean;
}

export type GameEventType =
  | "session_created"
  | "language_selected"
  | "briefing_started"
  | "mission_started"
  | "dtmf_received"
  | "puzzle_solved"
  | "sms_received"
  | "navigation_received"
  | "mission_won"
  | "mission_lost"
  | "session_closed";

export interface GameEvent {
  readonly sequence: number;
  readonly sessionId: string;
  readonly type: GameEventType;
  readonly occurredAt: number;
  readonly data: Readonly<Record<string, string | number | boolean>>;
}

export interface GameSessionSnapshot {
  readonly id: string;
  readonly status: SessionStatus;
  readonly language: Language | null;
  readonly createdAt: number;
  readonly missionStartedAt: number | null;
  readonly deadlineAt: number | null;
  readonly remainingMs: number | null;
  readonly terminalReason: TerminalReason | null;
  readonly progress: PuzzleProgress;
  readonly events: readonly GameEvent[];
}

export type RejectionReason =
  | "session_not_found"
  | "duplicate_message"
  | "invalid_state"
  | "invalid_input"
  | "incorrect_answer"
  | "already_terminal";

export interface GameCommandResult {
  readonly accepted: boolean;
  readonly reason?: RejectionReason;
  readonly session: GameSessionSnapshot | null;
}

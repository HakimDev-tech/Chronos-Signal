export interface HealthResponse {
  status: "ok";
  service: "chronos-api";
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}


export type DashboardSessionStatus =
  | "created" | "briefing" | "puzzle_1" | "puzzle_2" | "puzzle_3"
  | "won" | "lost" | "closed";

export interface DashboardSession {
  id: string;
  status: DashboardSessionStatus;
  language: "en" | "fr" | null;
  createdAt: number;
  missionStartedAt: number | null;
  deadlineAt: number | null;
  remainingMs: number | null;
  progress: {
    airlockInput: string;
    powerCoreSolved: boolean;
    navigationSolved: boolean;
  };
}

export interface DashboardTelemetryEvent {
  sequence: number;
  sessionId: string | null;
  type: string;
  occurredAt: number;
  details: Readonly<Record<string, string | number | boolean>>;
}

export type DashboardServerMessage =
  | { type: "snapshot"; serverTime: number; sessions: DashboardSession[]; events: DashboardTelemetryEvent[] }
  | { type: "event"; serverTime: number; event: DashboardTelemetryEvent }
  | { type: "session_update"; serverTime: number; session: DashboardSession }
  | { type: "heartbeat"; serverTime: number; sessions: Array<{ id: string; status: DashboardSessionStatus; remainingMs: number | null }> };

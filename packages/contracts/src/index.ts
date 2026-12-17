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

export type DashboardConnectionState = "connected" | "disconnected" | "degraded";

export type DashboardEventCategory = "game" | "voice" | "ai" | "sms" | "system";

export interface DashboardTelemetryEvent {
  readonly id: string;
  readonly sessionId: string | null;
  readonly occurredAt: number;
  readonly category: DashboardEventCategory;
  readonly type: string;
  readonly message: string;
  readonly durationMs?: number;
}

export interface DashboardSession {
  readonly id: string;
  readonly status: string;
  readonly language: "en" | "fr" | null;
  readonly createdAt: number;
  readonly missionStartedAt: number | null;
  readonly deadlineAt: number | null;
  readonly remainingMs: number | null;
  readonly terminalReason: string | null;
  readonly progress: {
    readonly airlockInputLength: number;
    readonly airlockSolved: boolean;
    readonly powerCoreSolved: boolean;
    readonly navigationSolved: boolean;
  };
}

export interface DashboardTelemetrySnapshot {
  readonly type: "snapshot";
  readonly generatedAt: number;
  readonly serverNow: number;
  readonly connection: DashboardConnectionState;
  readonly sessions: readonly DashboardSession[];
  readonly totals: {
    readonly active: number;
    readonly won: number;
    readonly lost: number;
    readonly total: number;
  };
  readonly latency: {
    readonly aiSamples: number;
    readonly aiAverageMs: number | null;
    readonly aiP95Ms: number | null;
    readonly voiceSamples: number;
    readonly voiceAverageMs: number | null;
  };
  readonly errorsLast15m: number;
  readonly events: readonly DashboardTelemetryEvent[];
}

export interface DashboardSessionResponse {
  readonly ticket: string;
  readonly expiresAt: number;
}

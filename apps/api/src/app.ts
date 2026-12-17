import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { Pool } from "pg";
import type { GameEngine } from "./game-engine/index.js";
import type { Language } from "./game-engine/types.js";
import { MISSION_CONTENT } from "./mission/content.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTwilioSmsRoutes } from "./routes/twilio-sms.js";
import { registerTwilioVoiceRoutes, type TwilioVoiceOptions } from "./routes/twilio-voice.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { TwilioSmsClient, type TwilioSmsClientOptions } from "./twilio/messaging.js";
import { registerTwilioFormParser } from "./twilio/form.js";
import { PostgresTwilioSessionRegistry, TwilioSessionRegistry } from "./twilio/session-registry.js";
import { PostgresGameStore } from "./persistence/postgres.js";

export interface TwilioSmsOptions extends TwilioSmsClientOptions {
  readonly engine: GameEngine;
  readonly publicBaseUrl: string;
  readonly puzzleClue: string | ((language: Language) => string);
}

export interface DashboardOptions {
  readonly engine: GameEngine;
  readonly accessToken: string;
  readonly telemetry?: DashboardTelemetryHub;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  voice?: TwilioVoiceOptions;
  sms?: TwilioSmsOptions;
  dashboard?: DashboardOptions;
  database?: Pool;
}¶»§q«^
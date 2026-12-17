import type { FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { Pool } from "pg";
import { PostgresGameStore } from "./persistence/postgres.js";
import { buildApp } from "./app.js";
import { resolveMissionIntegrationConfig } from "./config/integrations.js";
import { loadEnvironment } from "./config/env.js";
import { GameEngine } from "./game-engine/index.js";
import { MISSION_CONTENT, PRODUCTION_GAME_RULES } from "./mission/content.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { GeminiDialogue } from "./gemini/dialogue.js";
import { createGeminiVoiceHandlers } from "./gemini/voice-handlers.js";

async function startServer(): Promise<void> {
  const environment = loadEnvironment();
  const integration = resolveMissionIntegrationConfig(environment);
  if (environment.NODE_ENV === "production" && !environment.DATABASE_URL) {
    throw new Error("DATABASE_URL is required in production; persistent mission state cannot use in-memory storage.");
  }
  if (environment.NODE_ENV === "production" && !integration) {
    throw new Error("Complete Gemini, Twilio Voice/SMS, public HTTPS/WSS, and dashboard configuration is required in production.");
  }
  const logger = {
    level: environment.LOG_LEVEL,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.headers.x-twilio-signature",
        "req.headers.sec-websocket-protocol",
        "req.¶»§q«^
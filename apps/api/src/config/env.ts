import "dotenv/config";
import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DASHBOARD_ACCESS_TOKEN: z.string().trim().min(32).optional(),
  GAME_AIRLOCK_SEQUENCE: z.string().regex(/^[0-9*#]+$/).optional(),
  GAME_POWER_CORE_ANSWER: z.string().trim().min(1).optional(),
  GAME_NAVIGATION_ANSWER: z.string().trim().min(1).optional(),
  GEMINI_API_KEY: z.string().trim().min(1).optional(),
  GEMINI_MODEL: z.string().trim().min(1).default("gemini-4-hydrogen"),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(7_000),
  TWILIO_ACCOUNT_SID: z.string().regex(/^AC[0-9a-fA-F]{32}$/).optional(),
  TWILIO_AUTH_TOKEN: z.string().trim().min(1).optional(),
  TWILIO_FROM_NUMBER: z.string().regex(/^\+[1-9]\d{7,14}$/).optional(),
  TWILIO_MESSAGING_SERVICE_SID: z.string().regex(/^MG[0-9a-fA-F]{32}$/).optional(),
  TWILIO_PUBLIC_BASE_URL: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash;
  }, "must be an HTTPS origin").optional(),
  TWILIO_WEBSOCKET_URL: z.string().url().refine((value) => new URL(value).protocol === "wss:", "must use WSS").optional(),
  TWILIO_SMS_PUZZLE_CLUE: z.string().trim().min(1).max(1_600).optional()
}).superRefine((value, context) => {
  const gameRuleFields = [value.GAME_AIRLOCK_SEQUENCE, value.GAME_POWER_CORE_ANSWER, value.GAME_NAVIGATION_ANSWER];
  const hasAnyGameRule = gameRuleFields.some((field) => field !== undefined);
  const hasAllGameRules = gameRuleFields.every((field) => field !== undefined);
  if (hasAnyGameRule && !hasAllGameRules) {
    context.addIssue({ code: "custom", path: ["GAME_AIRLOCK_SEQUENCE"], message: "all three GAME_* puzzle rules must be configured together" });
  }
  if ((value.TWILIO_AUTH_TOKEN || value.DASHBOARD_ACCESS_TOKEN) && !hasAllGameRules) {
    context.addIssue({ code: "custom", path: ["GAME_AIRLOCK_SEQUENCE"], message: "game rules are required when Voice or dashboard telemetry is enabled" });
  }
  if (value.TWILIO_AUTH_TOKEN && (!value.TWILIO_PUBLIC_BASE_URL || !value.TWILIO_WEBSOCKET_URL || !value.GEMINI_API_KEY)) {
    context.addIssue({ code: "custom", path: ["TWILIO_AUTH_TOKEN"], message: "Twilio Voice requires public HTTPS/WSS URLs and GEMINI_API_KEY" });
  }
  const hasSmsConfiguration = Boolean(value.TWILIO_ACCOUNT_SID || value.TWILIO_FROM_NUMBER || value.TWILIO_MESSAGING_SERVICE_SID || value.TWILIO_SMS_PUZZLE_CLUE);
  if (hasSmsConfiguration) {
    if (!value.TWILIO_AUTH_TOKEN || !value.TWILIO_ACCOUNT_SID || !value.TWILIO_SMS_PUZZLE_CLUE) {
      context.addIssue({ code: "custom", path: ["TWILIO_ACCOUNT_SID"], message: "Twilio SMS requires Account SID, Auth Token, and puzzle clue" });
    }
    if (Boolean(value.TWILIO_FROM_NUMBER) === Boolean(value.TWILIO_MESSAGING_SERVICE_SID)) {
      context.addIssue({ code: "custom", path: ["TWILIO_FROM_NUMBER"], message: "configure exactly one Twilio sender: From number or Messaging Service SID" });
    }
  }
});

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const result = environmentSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
      .join("; ");

    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return Object.freeze(result.data);
}

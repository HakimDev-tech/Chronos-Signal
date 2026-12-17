import type { Environment } from "./env.js";

export interface MissionIntegrationConfig {
  readonly geminiApiKey: string;
  readonly accountSid: string;
  readonly authToken: string;
  readonly publicBaseUrl: string;
  readonly websocketUrl: string;
  readonly dashboardAccessToken: string;
  readonly fromNumber?: string;
  readonly messagingServiceSid?: string;
  readonly smsPuzzleClueOverride?: string;
}

const REQUIRED_KEYS = [
  "GEMINI_API_KEY",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_PUBLIC_BASE_URL",
  "TWILIO_WEBSOCKET_URL",
  "DASHBOARD_ACCESS_TOKEN"
] as const;

export function resolveMissionIntegrationConfig(environment: Environment): MissionIntegrationConfig | null {
  const hasAnyIntegrationSetting = [
    ...REQUIRED_KEYS.map((key) => environment[key]),
    environment.TWILIO_FROM_NUMBER,
    environment.TWILIO_MESSAGING_SERVICE_SID
  ].some(Boolean);

  if (!hasAnyIntegrationSetting) return null;

  const missing = REQUIRED_KEYS.filter((key) => !environment[key]);
  if (missing.length > 0) {
    throw new Error("Mission integrations are partially configured. Missing: " + missing.join(", "));
  }

  const hasPhoneNumber = Boolean(environment.TWILIO_FROM_NUMBER);
  const hasMessagingService = Boolean(environment.TWILIO_MESSAGING_SERVICE_SID);
  if (hasPhoneNumber === hasMessagingService) {
    throw new Error("Configure exactly one Twilio sender: TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID.");
  }

  return {
    geminiApiKey: environment.GEMINI_API_KEY!,
    accountSid: environment.TWILIO_ACCOUNT_SID!,
    authToken: environment.TWILIO_AUTH_TOKEN!,
    publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL!,
    websocketUrl: environment.TWILIO_WEBSOCKET_URL!,
    dashboardAccessToken: environment.DASHBOARD_ACCESS_TOKEN!,
    ...(hasPhoneNumber ? { fromNumber: environment.TWILIO_FROM_NUMBER! } : {}),
    ...(hasMessagingService ? { messagingServiceSid: environment.TWILIO_MESSAGING_SERVICE_SID! } : {}),
    ...(environment.TWILIO_SMS_PUZZLE_CLUE
      ? { smsPuzzleClueOverride: environment.TWILIO_SMS_PUZZLE_CLUE }
      : {})
  };
}

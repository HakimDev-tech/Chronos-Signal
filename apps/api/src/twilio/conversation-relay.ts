import type { Language } from "../game-engine/types.js";

export interface RelaySetupMessage {
  readonly type: "setup";
  readonly callSid: string;
  readonly sessionId: string;
  readonly customParameters: Readonly<Record<string, string>>;
  readonly connectionType?: "initial" | "reconnect";
}

export type RelayInboundMessage =
  | RelaySetupMessage
  | { readonly type: "prompt"; readonly voicePrompt: string; readonly last?: boolean; readonly lang?: string }
  | { readonly type: "dtmf"; readonly digit: string }
  | { readonly type: "interrupt"; readonly utteranceUntilInterrupt?: string; readonly durationUntilInterruptMs?: number }
  | { readonly type: "error"; readonly description: string }
  | { readonly type: "info"; readonly name: string; readonly value?: unknown };

export interface RelayTextMessage {
  readonly type: "text";
  readonly token: string;
  readonly last: boolean;
  readonly interruptible?: boolean;
  readonly preemptible?: boolean;
  readonly lang?: string;
}

export function parseRelayMessage(raw: string): RelayInboundMessage | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== "object" || !("type" in value)) return null;
  const message = value as Record<string, unknown>;

  switch (message.type) {
    case "setup": {
      const parameters = message.customParameters;
      if (typeof message.callSid !== "string") return null;
      const customParameters = parameters && typeof parameters === "object"
        ? Object.fromEntries(Object.entries(parameters).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
        : {};
      // Twilio sessionId is a provider VX SID; the game session is our explicit custom parameter.
      const sessionId = customParameters.sessionId ?? (typeof message.sessionId === "string" ? message.sessionId : undefined);
      if (!sessionId) return null;
      return {
        type: "setup", callSid: message.callSid, sessionId, customParameters,
        ...(message.connectionType === "initial" || message.connectionType === "reconnect" ? { connectionType: message.connectionType } : {})
      };
    }
    case "prompt":
      if (typeof message.voicePrompt !== "string") return null;
      return {
        type: "prompt", voicePrompt: message.voicePrompt,
        ...(typeof message.last === "boolean" ? { last: message.last } : {}),
        ...(typeof message.lang === "string" ? { lang: message.lang } : {})
      };
    case "dtmf":
      return typeof message.digit === "string" && /^[0-9*#]$/.test(message.digit) ? { type: "dtmf", digit: message.digit } : null;
    case "interrupt":
      return {
        type: "interrupt",
        ...(typeof message.utteranceUntilInterrupt === "string" ? { utteranceUntilInterrupt: message.utteranceUntilInterrupt } : {}),
        ...(typeof message.durationUntilInterruptMs === "number" ? { durationUntilInterruptMs: message.durationUntilInterruptMs } : {})
      };
    case "error":
      return typeof message.description === "string" ? { type: "error", description: message.description } : null;
    case "info":
      return typeof message.name === "string" ? { type: "info", name: message.name, value: message.value } : null;
    default:
      return null;
  }
}

export function createConversationRelayTwiML(input: {
  readonly websocketUrl: string;
  readonly completionUrl: string;
  readonly sessionId: string;
  readonly welcomeGreeting?: string;
}): string {
  const escapeXml = (value: string): string => value
    .replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll("'", "&apos;");
  const greetingText = input.welcomeGreeting ?? "Welcome to Chronos Signal. For English, press 1. Pour le français, appuyez sur 2.";
  const greeting = ' welcomeGreeting="' + escapeXml(greetingText) + '" welcomeGreetingInterruptible="dtmf"';
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Response>\n  <Connect action="' + escapeXml(input.completionUrl) + '">\n' +
    '    <ConversationRelay url="' + escapeXml(input.websocketUrl) + '" language="en-US" ttsProvider="ElevenLabs" transcriptionProvider="Deepgram" speechModel="nova-3-general" dtmfDetection="true" interruptible="any" preemptible="true" applicationReconnect="true"' + greeting + '>\n' +
    '      <Language code="en-US" ttsProvider="ElevenLabs" voice="UgBBYS2sOqTuMpoF3BR0" transcriptionProvider="Deepgram" speechModel="nova-3-general" />\n' +
    '      <Language code="fr-FR" ttsProvider="ElevenLabs" voice="a5n9pJUnAhX4fn7lx3uo" transcriptionProvider="Deepgram" speechModel="nova-3-general" />\n' +
    '      <Parameter name="sessionId" value="' + escapeXml(input.sessionId) + '" />\n' +
    '    </ConversationRelay>\n  </Connect>\n</Response>';
}

export function languageFromSelectionDigit(digit: string): Language | null {
  if (digit === "1") return "en";
  if (digit === "2") return "fr";
  return null;
}

export function languageCode(language: Language): string {
  return language === "fr" ? "fr-FR" : "en-US";
}

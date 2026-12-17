import twilio from "twilio";

export type TwilioParameters = Readonly<Record<string, string | number | boolean | null | undefined>>;

/**
 * Validate webhook signatures with Twilio's maintained SDK implementation.
 * The URL must be the externally visible HTTPS URL configured in Twilio; never
 * derive its host from untrusted Forwarded/X-Forwarded-* headers.
 */
export function validateTwilioSignature(
  authToken: string,
  signature: string | undefined,
  url: string,
  parameters: TwilioParameters = {}
): boolean {
  if (!authToken.trim() || !signature) return false;
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined && value !== null) normalized[key] = String(value);
  }
  try {
    return twilio.validateRequest(authToken, signature, url, normalized);
  } catch {
    return false;
  }
}

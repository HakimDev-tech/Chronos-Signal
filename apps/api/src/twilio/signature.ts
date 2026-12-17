import { createHmac, timingSafeEqual } from "node:crypto";

export type TwilioParameters = Readonly<Record<string, string | number | boolean | null | undefined>>;

export function validateTwilioSignature(authToken: string, signature: string | undefined, url: string, parameters: TwilioParameters = {}): boolean {
  if (!authToken || !signature) return false;
  const canonical = Object.keys(parameters)
    .filter((key) => parameters[key] !== undefined && parameters[key] !== null)
    .sort()
    .reduce((value, key) => value + key + String(parameters[key]), url);
  const expected = createHmac("sha1", authToken).update(canonical, "utf8").digest("base64");
  const receivedBuffer = Buffer.from(signature, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  return receivedBuffer.length === expectedBuffer.length && timingSafeEqual(receivedBuffer, expectedBuffer);
}

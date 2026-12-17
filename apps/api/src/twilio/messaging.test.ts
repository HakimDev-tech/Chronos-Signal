import { describe, expect, it, vi } from "vitest";
import { TwilioSmsClient } from "./messaging.js";

const ACCOUNT_SID = "AC" + "a".repeat(32);
const AUTH_TOKEN = "twilio-test-token";
const FROM = "+15005550006";
const TO = "+213555000001";

describe("TwilioSmsClient", () => {
  it("sends a form-encoded SMS with HTTP Basic authentication", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      sid: "SM" + "b".repeat(32), status: "queued"
    }), { status: 201, headers: { "content-type": "application/json" } }));
    const client = new TwilioSmsClient({ accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, fromNumber: FROM, fetcher });
    const sent = await client.send({ to: TO, body: "Electrical schematic: A -> B -> C" });

    expect(sent).toEqual({ messageSid: "SM" + "b".repeat(32), status: "queued" });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/" + ACCOUNT_SID + "/Messages.json");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Basic " + Buffer.from(ACCOUNT_SID + ":" + AUTH_TOKEN).toString("base64")
    );
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("To")).toBe(TO);
    expect(form.get("From")).toBe(FROM);
    expect(form.get("Body")).toBe("Electrical schematic: A -> B -> C");
  });

  it("supports Messaging Service SID instead of a From number", async () => {
    const serviceSid = "MG" + "c".repeat(32);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      sid: "SM" + "d".repeat(32)
    }), { status: 201 }));
    const client = new TwilioSmsClient({
      accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN,
      messagingServiceSid: serviceSid, fetcher
    });
    await client.send({ to: TO, body: "Clue" });
    const form = new URLSearchParams(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(form.get("MessagingServiceSid")).toBe(serviceSid);
    expect(form.has("From")).toBe(false);
  });

  it("rejects invalid configuration and message payloads", async () => {
    expect(() => new TwilioSmsClient({ accountSid: "bad", authToken: AUTH_TOKEN, fromNumber: FROM }))
      .toThrow("Account SID");
    expect(() => new TwilioSmsClient({ accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN }))
      .toThrow("exactly one");
    const client = new TwilioSmsClient({ accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, fromNumber: FROM });
    await expect(client.send({ to: "0555000001", body: "Clue" })).rejects.toThrow("E.164");
    await expect(client.send({ to: TO, body: " " })).rejects.toThrow("1 to 1600");
    await expect(client.send({ to: TO, body: "x".repeat(1_601) })).rejects.toThrow("1 to 1600");
  });

  it("surfaces Twilio API errors without exposing response content", async () => {
    const client = new TwilioSmsClient({
      accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, fromNumber: FROM,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider payload", { status: 429 }))
    });
    await expect(client.send({ to: TO, body: "Clue" })).rejects.toThrow("HTTP 429");
  });
});

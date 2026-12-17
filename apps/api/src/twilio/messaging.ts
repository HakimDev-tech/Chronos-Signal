export interface TwilioSmsClientOptions {
  readonly accountSid: string;
  readonly authToken: string;
  readonly fromNumber?: string;
  readonly messagingServiceSid?: string;
  readonly fetcher?: typeof fetch;
}

export interface SendSmsInput {
  readonly to: string;
  readonly body: string;
}

export interface SentSms {
  readonly messageSid: string;
  readonly status: string | null;
}

const E164 = /^\+[1-9]\d{7,14}$/;
const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

export class TwilioSmsClient {
  private readonly accountSid: string;
  private readonly authToken: string;
  private readonly fromNumber: string | undefined;
  private readonly messagingServiceSid: string | undefined;
  private readonly fetcher: typeof fetch;

  constructor(options: TwilioSmsClientOptions) {
    if (!ACCOUNT_SID.test(options.accountSid)) throw new Error("A valid Twilio Account SID is required.");
    if (!options.authToken.trim()) throw new Error("Twilio Auth Token is required.");
    if (Boolean(options.fromNumber) === Boolean(options.messagingServiceSid)) {
      throw new Error("Configure exactly one Twilio From number or Messaging Service SID.");
    }
    if (options.fromNumber && !E164.test(options.fromNumber)) throw new Error("Twilio From number must use E.164 format.");
    if (options.messagingServiceSid && !MESSAGING_SERVICE_SID.test(options.messagingServiceSid)) {
      throw new Error("A valid Twilio Messaging Service SID is required.");
    }
    this.accountSid = options.accountSid;
    this.authToken = options.authToken;
    this.fromNumber = options.fromNumber;
    this.messagingServiceSid = options.messagingServiceSid;
    this.fetcher = options.fetcher ?? fetch;
  }

  async send(input: SendSmsInput): Promise<SentSms> {
    if (!E164.test(input.to)) throw new Error("SMS recipient must use E.164 format.");
    if (!input.body.trim() || input.body.length > 1_600) throw new Error("SMS body must contain 1 to 1600 characters.");

    const form = new URLSearchParams({ To: input.to, Body: input.body });
    if (this.fromNumber) form.set("From", this.fromNumber);
    if (this.messagingServiceSid) form.set("MessagingServiceSid", this.messagingServiceSid);

    const url = `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`;
    const authorization = Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64");
    const response = await this.fetcher(url, {
      method: "POST",
      headers: {
        authorization: `Basic ${authorization}`,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: form.toString()
    });
    if (!response.ok) throw new Error(`Twilio Messages API returned HTTP ${response.status}.`);

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") throw new Error("Twilio Messages API returned an invalid response.");
    const message = payload as { sid?: unknown; status?: unknown };
    if (typeof message.sid !== "string" || !message.sid.startsWith("SM")) {
      throw new Error("Twilio Messages API response did not contain a Message SID.");
    }
    return {
      messageSid: message.sid,
      status: typeof message.status === "string" ? message.status : null
    };
  }
}

export interface TwilioSessionBinding {
  readonly callSid: string;
  readonly sessionId: string;
  readonly playerNumber: string;
  readonly twilioNumber: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

const E164 = /^\+[1-9]\d{7,14}$/;

function pairKey(playerNumber: string, twilioNumber: string): string {
  return `${playerNumber}\u0000${twilioNumber}`;
}

export class TwilioSessionRegistry {
  private readonly byCallSid = new Map<string, TwilioSessionBinding>();
  private readonly bySessionId = new Map<string, TwilioSessionBinding>();
  private readonly byPhonePair = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { readonly ttlMs?: number; readonly now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? 10 * 60_000;
    this.now = options.now ?? Date.now;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 60_000 || this.ttlMs > 60 * 60_000) {
      throw new Error("Twilio session registry TTL must be between 1 and 60 minutes.");
    }
  }

  register(input: {
    readonly callSid: string;
    readonly sessionId: string;
    readonly playerNumber: string;
    readonly twilioNumber: string;
  }): boolean {
    this.prune();
    if (
      !input.callSid.trim() ||
      !input.sessionId.trim() ||
      !E164.test(input.playerNumber) ||
      !E164.test(input.twilioNumber) ||
      this.byCallSid.has(input.callSid) ||
      this.bySessionId.has(input.sessionId) ||
      this.byPhonePair.has(pairKey(input.playerNumber, input.twilioNumber))
    ) return false;

    const createdAt = this.now();
    const binding: TwilioSessionBinding = Object.freeze({
      ...input,
      createdAt,
      expiresAt: createdAt + this.ttlMs
    });
    this.byCallSid.set(binding.callSid, binding);
    this.bySessionId.set(binding.sessionId, binding);
    this.byPhonePair.set(pairKey(binding.playerNumber, binding.twilioNumber), binding.callSid);
    return true;
  }

  getByCallSid(callSid: string): TwilioSessionBinding | null {
    this.prune();
    return this.byCallSid.get(callSid) ?? null;
  }

  getBySessionId(sessionId: string): TwilioSessionBinding | null {
    this.prune();
    return this.bySessionId.get(sessionId) ?? null;
  }

  getByPhonePair(playerNumber: string, twilioNumber: string): TwilioSessionBinding | null {
    this.prune();
    const callSid = this.byPhonePair.get(pairKey(playerNumber, twilioNumber));
    return callSid ? this.byCallSid.get(callSid) ?? null : null;
  }

  unregister(callSid: string): void {
    const binding = this.byCallSid.get(callSid);
    if (!binding) return;
    this.byCallSid.delete(callSid);
    this.bySessionId.delete(binding.sessionId);
    this.byPhonePair.delete(pairKey(binding.playerNumber, binding.twilioNumber));
  }

  clear(): void {
    this.byCallSid.clear();
    this.bySessionId.clear();
    this.byPhonePair.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [callSid, binding] of this.byCallSid) {
      if (binding.expiresAt <= now) this.unregister(callSid);
    }
  }
}

export function normalizeAnswer(value: string): string {
  return value.trim().replace(/\\s+/g, " ").toLocaleUpperCase("en-US");
}

export function isDtmfCharacter(value: string): boolean {
  return /^[0-9*#]$/.test(value);
}

/**
 * Retains the longest suffix of the current input that is also a prefix of
 * the expected sequence. This permits overlapping sequence prefixes without
 * accepting an out-of-order digit.
 */
export function nextDtmfProgress(current: string, key: string, expected: string): string {
  const candidate = current + key;
  for (let length = Math.min(candidate.length, expected.length); length > 0; length -= 1) {
    if (candidate.endsWith(expected.slice(0, length))) {
      return expected.slice(0, length);
    }
  }
  return "";
}

/** Speech transcripts often add terminal punctuation; strip boundary punctuation only. */
export function normalizeNavigationAnswer(value: string): string {
  return normalizeAnswer(value).replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, "");
}

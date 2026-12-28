/**
 * Spots text that looks like a password, code or token, so it is refused
 * before it is used for anything. The browser runs the same check first; this
 * one is what holds when somebody calls the API directly.
 *
 * It errs towards asking the visitor to rephrase: "I forgot my password" is
 * an ordinary question and passes, "my password is hunter2" does not.
 */
const PATTERNS: RegExp[] = [
  // "password is x", "passcode: x", "pwd = x"
  /\b(?:pass(?:word|code|phrase)|pwd|pin|otp)\b\s*(?:is|was|:|=)\s*(?!(?:not|wrong|incorrect|expired|too|required|correct|case|invalid|missing|weak|safe|secure|stored|the|a|an|my|on|for|in)\b)\S{3,}/i,
  // "code is 123456", "verification code 123456"
  /\b(?:code|otp|pin)\b\D{0,12}\b\d{4,8}\b/i,
  /\bbearer\s+[a-z0-9._~+/-]{12,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|pk|rk|ghp|gho|xox[abp]|AIza|AKIA)[-_]?[A-Za-z0-9_-]{16,}/,
  /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/,
  /\b(?:api[\s_-]?key|secret|access[\s_-]?token|refresh[\s_-]?token)\b\s*(?:is|:|=)\s*\S{6,}/i,
  /[?&](?:token|code|key|secret)=[^&\s]{8,}/i,
  // Payment card length digit runs.
  /\b(?:\d[ -]?){13,19}\b/,
];

export function looksLikeSecret(text: string): boolean {
  return PATTERNS.some((pattern) => pattern.test(text));
}

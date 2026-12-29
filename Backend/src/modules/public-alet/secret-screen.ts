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
  // The top of a pasted email, which can carry private routing details.
  /^(?:received: from|dkim-signature:|authentication-results:|arc-seal:|message-id:|return-path:)/im,
  // An ordinary email copied from a mail app: two or more of its top lines.
  /^\s*(?:from|sent|to|cc|subject|date):\s*\S.*(?:\r?\n.*){0,3}?\r?\n\s*(?:from|sent|to|cc|subject|date):\s*\S/im,
  // The same once its lines have been joined into one.
  /\bfrom:\s*\S.{0,300}?\s(?:to|sent|date|subject):\s*\S/i,
  /\breceived: from \S|\bdkim-signature:\s*v=|\bauthentication-results:\s*\S|\b(?:message-id|return-path):\s*</i,
  // Payment card length digit runs.
  /\b(?:\d[ -]?){13,19}\b/,
];

export function looksLikeSecret(text: string): boolean {
  // The code in a delivery failure is not a secret, and helps to explain it.
  const checked = text.replace(/\b(?:error|status|bounce|smtp|response)\s+codes?\b/gi, "error");
  return PATTERNS.some((pattern) => pattern.test(checked));
}

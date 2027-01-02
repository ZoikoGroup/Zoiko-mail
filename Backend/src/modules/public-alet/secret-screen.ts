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
  /\b(?:pass(?:word|code|phrase)|pwd|pin|otp)\b\s*(?:is|was|:|=)\s*(?!still (?:not|being|the)\b|(?:not|wrong|incorrect|expired|too|required|correct|case|invalid|missing|weak|safe|secure|stored|the|a|an|my|on|for|in)\b)\S{3,}/i,
  // "code is 123456", "verification code 123456"
  /\b(?:code|otp|pin)\b\D{0,12}\b\d{4,8}\b/i,
  /\bbearer\s+[a-z0-9._~+/-]{12,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|pk|rk|ghp|gho|xox[abp]|AIza|AKIA)[-_]?[A-Za-z0-9_-]{16,}/,
  // Keys and tokens of other services, by the way they begin: Groq, GitHub, GitLab, Slack, npm, Hugging Face, SendGrid, Google.
  /\b(?:gsk_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|SG\.|ya29\.)[A-Za-z0-9_.-]{16,}/,
  /(?:^|[^A-Za-z0-9])1\/\/0[A-Za-z0-9_-]{20,}/,
  /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/,
  /\b(?:api[\s_-]?key|secret|access[\s_-]?token|refresh[\s_-]?token)\b\s*(?:is|:|=)\s*\S{6,}/i,
  // "client_secret=x", "AWS_SECRET_ACCESS_KEY=x", "DB_PASSWORD=x", as in a settings file.
  /(?:pass(?:word|wd)|secret|token|api_?key|access_?key|private_?key)[a-z_]{0,20}["']?\s{0,3}[=:]\s{0,3}["']?(?=\S{0,200}\d)[^\s"']{6,}/i,
  // "https://name:password@host"
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{1,100}:[^\s/@]{1,100}@/i,
  /[?&](?:token|code|key|secret)=[^&\s]{8,}/i,
  // The top of a pasted email, which can carry private routing details.
  /^(?:received: from|dkim-signature:|authentication-results:|arc-seal:|message-id:|return-path:)/im,
  // An ordinary email copied from a mail app: two or more of its top lines.
  /^\s*(?:from|sent|to|cc|subject|date):\s*\S.*(?:\r?\n.*){0,3}?\r?\n\s*(?:from|sent|to|cc|subject|date):\s*\S/im,
  // The same once its lines have been joined into one.
  /\bfrom:\s*[^\s,].{0,300}?\s(?:to|sent|date|subject):\s*[^\s,]/i,
  /\breceived: from \S|\bdkim-signature:\s*v=|\bauthentication-results:\s*\S|\b(?:message-id|return-path):\s*</i,
  // "password hunter22", "pass: Sunny2024": a word with letters and digits straight after it.
  /\b(?:pass(?:word|code|phrase|wd)|pwd)\b[\s"'(>–—-]{1,5}(?!(?:(?:office|outlook|microsoft|m)365|windows1[01]|2fa)\b|\S{1,64}@\S{1,100}\.\S)(?=\S{0,60}\d)\S{6,}/i,
  /\bpass\s{0,3}[:=]\s{0,3}(?=\S{0,60}\d)\S{4,}/i,
  // "my password is the blue horse 9"
  /\bpass(?:word|code|phrase)\s+(?:is|was)\s+(?:the|an?|my)\s+(?!(?:same|only|one|problem|issue|new|old|first|second|last)\b)[^\n.?!]{0,60}\d/i,
  // "login admin / Sup3rPass"
  /\b(?:log[\s-]?in|sign[\s-]?in|credentials?|user(?:name)?|admin)\b[^\n?]{0,40}\s[/|]\s{1,3}(?!(?:office|outlook|microsoft|m)365\b)(?=\S{0,60}\d)(?=\S{0,60}[a-z])\S{6,}/i,
  // The same in the languages visitors are most likely to write.
  /\b(?:contrase(?:ñ|n)a|mot de passe|passwort|kennwort|senha|parola|wachtwoord)\b\s{0,3}(?:(?:es|est|ist|é|è|is)\s|[:=])?\s{0,3}(?=\S{0,60}[\d!@#$%&*])\S{4,}/i,
  // "recovery code ABCD-2345", "backup codes: k3jd-93kd"
  /\b(?:recovery|back-?up|one[\s-]?time|verification|reset|2fa|mfa)\s+(?:codes?|keys?)\b[^\S\n]{0,3}(?:(?:is|are|was|were)\b|[:=-])?\s{0,3}(?=[a-z0-9-]{0,60}\d)[a-z0-9]{3,}[a-z0-9-]{3,}/i,
  /\b(?:[Rr]ecovery|[Bb]ack-?up)\s+(?:codes?|keys?)\b[^\n]{0,12}\b[A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+\b/,
  // Nothing but a sign-in code.
  /^\s*(?:\d{6,8}|\d{3}[ -]\d{3})\s*$/,
  // A US social security number.
  /\b\d{3}-\d{2}-\d{4}\b|\bssn\b\D{0,20}\d{3}[ -]?\d{2}[ -]?\d{4}\b/i,
  // Payment card length digit runs.
  /\b(?:\d[ -]?){13,19}\b/,
];

export function looksLikeSecret(text: string): boolean {
  // The code in a delivery failure is not a secret, and helps to explain it.
  const checked = text.replace(/\b(?:error|status|bounce|smtp|response)\s+codes?\b/gi, "error");
  return PATTERNS.some((pattern) => pattern.test(checked));
}

import type { Turn } from "./parts";

/**
 * What a question names, for the questions that are answered by a published
 * record and not by AI. It only decides which record is shown.
 */
const PROVIDERS: Array<[string, RegExp]> = [
  ["google-workspace", /\b(?:google workspace|g ?suite|workspace gmail|gmail for (?:work|business))\b/i],
  ["gmail", /\b(?:gmail|google ?mail|google)\b/i],
  ["microsoft-365", /\b(?:microsoft|office ?365|m365|o365|exchange)\b/i],
  ["outlook-com", /\b(?:outlook|hotmail|live\.com|msn)\b/i],
  ["zoho-mail", /\bzoho\b/i],
  ["other", /\b(?:imap|yahoo|icloud|proton(?:mail)?|aol|fastmail|gmx|yandex)\b/i],
];
export const providerIn = (question: string) => PROVIDERS.find(([, words]) => words.test(question))?.[0] ?? null;

export function goalIn(question: string): "connect" | "migrate" | "host" | null {
  if (/\b(?:migrat\w*|mov(?:e|ing)|transfer\w*|import\w*|switch\w*|bring\w*|old (?:mail|email|messages)|history)\b/i.test(question)) return "migrate";
  if (/\b(?:host\w*|mx|dns|my (?:own |company )?domain)\b/i.test(question)) return "host";
  if (/\b(?:connect\w*|link\w*|add|use|work(?:s|ing)? with|support\w*|sync\w*)\b/i.test(question)) return "connect";
  return null;
}

const CLAIMS: Array<[string, RegExp]> = [
  ["assurance", /\b(?:soc ?[123]?|iso(?:[ -]?\d+)?|certif\w*|accredit\w*|complian\w*|audit\w*|attest\w*|hipaa|pci|fedramp|pen(?:etration)?[ -]?test\w*|questionnaire)\b/i],
  ["ai-controls", /\b(?:ai|a\.i\.|model|train(?:ed|ing)?|alet)\b/i],
  ["email-authentication", /\b(?:spf|dkim|dmarc|spoof\w*|mta-sts)\b/i],
  ["resilience", /\b(?:backups?|disaster|recover\w*|redundan\w*|continuity|uptime|sla|failover)\b/i],
  ["architecture", /\b(?:architect\w*|data ?cent(?:er|re)s?|hosted|hosting|aws|azure|servers?|regions?|residency|where .*stored)\b/i],
  ["privacy", /\b(?:privacy|gdpr|ccpa|dpa|personal data|subprocessors?|sell)\b/i],
  ["security-controls", /\b(?:encrypt\w*|secur\w*|safe|mfa|2fa|access control)\b/i],
];
export const claimTopicIn = (question: string) => CLAIMS.find(([, words]) => words.test(question))?.[0] ?? null;

/** Common small words that English does not have, for the likeliest languages. */
// Built from text: the project's compiler target does not accept these flags on a literal.
const ELSEWHERE = new RegExp(String.raw`(?:^|[\s¿¡])(?:el|los|las|una|cómo|como|qué|puedo|correo|für|und|nicht|wie|ich|ist|kann|les|des|une|est|je|comment|puis|não|uma|meu|você|il|che|posso|mio|kaise|kya|hai|mera|mujhe|nahi|karna)(?=[\s?!.,]|$)`, "giu");
const LETTER = new RegExp(String.raw`\p{L}`, "gu");
const LATIN = new RegExp(String.raw`\p{Script=Latin}`, "u");

/** Whether it is clearly not English. Said only beside "I can't verify that". */
export function notEnglish(question: Turn["question"]): boolean {
  const letters = question.match(LETTER) ?? [];
  if (letters.length < 4) return false;
  const latin = letters.filter((c) => LATIN.test(c)).length;
  return latin / letters.length < 0.5 || (question.match(ELSEWHERE)?.length ?? 0) >= 2;
}

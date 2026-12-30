/**
 * Questions that have one right place to go. They are recognised by fixed
 * patterns before any search or AI, because a price, a service status, a
 * provider's support or a stolen account must never be answered from a guide
 * that happens to use similar words.
 */
export type AnswerRoute = "security" | "privacy" | "account" | "contact" | "plans" | "status" | "trust" | "moving" | "start";

const PROVIDER = String.raw`(?:gmail|google\s+(?:workspace|mail)|g\s?suite|outlook(?:\.com)?|(?:microsoft|office)\s*365|m365|exchange|hotmail|yahoo|zoho|icloud|proton\s?mail|fastmail|imap|pop3?|(?:another|other|my\s+current)\s+(?:email\s+)?provider)`;
const ROUTES: Array<[AnswerRoute, RegExp]> = [
  // First: somebody losing control of an account needs the way back, now.
  ["security", /\b(?:hacked|hijack(?:ed|ing)?|taken over|account takeover|(?:account|mailbox|email|password)\b.*\b(?:compromised|stolen|breached|leaked)|(?:some(?:one|body)(?: else)?|stranger|attacker|hacker)\b.*\b(?:signed in|logged in|access(?:ed)?|using|changed|sending|in)\b.*(?:\b(?:my|our)\b|$)|unauthori[sz]ed\s+(?:access|sign[\s-]?in|log[\s-]?in)|suspicious\s+(?:sign[\s-]?in|log[\s-]?in|activity)|(?:clicked|opened)\b.*\b(?:phishing|suspicious|scam)|(?:lost|stole[n]?)\b.*\b(?:phone|laptop|device))\b/i],
  ["privacy", /\b(?:delete|erase|remove|access|export|copy of)\b.*\b(?:my|personal)\s+(?:personal\s+)?(?:data|information)\b|\b(?:gdpr|ccpa)\s+request\b/i],
  ["account", /^(?:(?:please|alet|hey|hi|hello|(?:can|could|will|would)\s+(?:you|alet|it|this chat))[\s,]+)*(?:read|review|access|look (?:at|in|into|through)|show|find|search|check|open|delete|list|summari[sz]e|send|reply|forward|unlock|reset)\b.*\b(?:my|our)\b|\bwhere\s+(?:is|are|did)\s+(?:all\s+)?(?:my|our)\s+(?:e-?mails?|messages?|mail|folders?|contacts)\b|\b(?:my|our)\s+(?:e-?mails?|messages?|mail|folders?)\s+(?:is|are|have|has)\s+(?:gone|missing|disappeared|vanished)\b|\b(?:write|send|reply|forward|draft)\b.*\b(?:e-?mails?|messages?|mail)\b.*\b(?:for me|on my behalf)\b/i],
  ["contact", /\b(?:speak|talk|chat)\b.*\b(?:person|human|someone|agent|representative|sales|support)\b|\b(?:contact|call|email|phone)\s+(?:you|support|sales|the team)\b|\b(?:book|request|get|see|want)\b.*\bdemo\b/i],
  ["plans", /\b(?:prices?|pricing|costs?|how much(?!\s+(?:storage|space|room|data|mail|e-?mail)\b)|discounts?|quote|refunds?|subscriptions?|(?:free|paid|cheapest)\s+(?:plan|tier|trial|version)|compare\s+(?:the\s+)?plans|(?:which|what)\s+plans?|(?:cancel|change|upgrade|downgrade|renew|switch)\b.*\bplan|(?:upgrade|downgrade)\b.*\b(?:account|workspace)|billing|bills?|invoices?)\b|[$€£₹]\s?\d/i],
  ["status", /\b(?:is|are|was|were)\b.*\b(?:down|offline|unavailable|having (?:a )?problems?|not working)\b|\b(?:outages?|uptime|service status|status page|maintenance|incidents?)\b|\bwhen\b.*\b(?:fixed|back up|resolved|working again)\b|\b(?:e-?mails?|mail|messages?)\b.*\b(?:delay(?:ed|s)?|slow)\b|\b(?:delay(?:ed|s)?|slow)\b.*\b(?:e-?mails?|mail|messages?)\b/i],
  ["trust", /\b(?:soc[\s-]?[123]|iso(?:\s?\/\s?iec)?[\s-]?27\d{3}|hipaa|fedramp|pci(?:\s?dss)?|gdpr|ccpa|certifi(?:ed|cations?|cates?)|complian(?:t|ce)|pen(?:etration)?[\s-]?test(?:s|ing)?|audit reports?|security (?:architecture|practices|measures|certifications?|controls?|review|questionnaire|whitepaper)|data residency|data cent(?:er|re)s?|encrypt(?:ed|ion|s)?|sub-?processors?|how\s+(?:secure|safe)|(?:is|are)\s+(?:zoiko(?:\s+mail)?|alet|(?:my|our|the|your)\s+(?:data|e-?mails?|mail|messages?|information|service|product|platform)|it|you)\s+(?:\w+\s+)?(?:secure|safe|private)(?!\s+to\b)|where\b.*\bdata\b.*\b(?:stored|kept|held|hosted))\b/i],
  ["moving", new RegExp(String.raw`\b(?:support(?:s|ed)?|compatible|works?|use|using|connect|link|add|integrate|import|migrate|move|transfer|bring|switch|sync|keep)\b.*\b${PROVIDER}\b|\b${PROVIDER}\b.*\b(?:support(?:ed)?|compatible|works?|connect|import|migrate|move|transfer|sync)\b|\b(?:import|migrat(?:e|ion|ing)|transfer|move|bring)\b.*\b(?:old|existing|past|history|e-?mails?|mail|messages?|mailbox(?:es)?|calendars?)\b|\bmigrat(?:e|ion|ing)\b`, "i")],
  ["start", /\b(?:sign(?:ing)?[\s-]?up|get(?:ting)? started|creat(?:e|ing)\s+(?:an?\s+|my\s+|our\s+)?(?:new\s+)?(?:organi[sz]ation\s+)?(?:workspace|account)|(?:accept|got|received|have|use)\s+(?:an?\s+|my\s+|the\s+)?invit(?:e|ation)|join\s+(?:an?\s+|my\s+|the\s+)?(?:\w+\s+)?workspace)\b/i],
];

/** Something that fails needs the troubleshooting guide, not a list of providers. */
const FAILS_TO_CONNECT = /\b(?:won['’]?t|will not|can(?:['’]?t|not)|could(?:n['’]?t| not)|unable to|fail(?:s|ed|ing)?(?: to)?|error)\b.*\b(?:connect|link|sync)|\b(?:connect|link|sync)\w*\b.*\b(?:fail(?:s|ed|ing)?|errors?|not working)\b/i;

/** One person's password or sign-in not working is not an outage. */
const CANNOT_SIGN_IN = /\b(?:passwords?|codes?|sign(?:ing)?[\s-]?in|log(?:ging)?[\s-]?in)\b.*\bnot working\b/i;

/**
 * Somebody already in the mail app who asks to connect a mailbox or reset a
 * password can do it in Settings, so the guides are tried first there.
 */
export const guidesFirst = (route: AnswerRoute, question: string): boolean => route === "moving" || (route === "account" && /\bpassword\b/i.test(question));

export const routeFor = (question: string): AnswerRoute | null => {
  const route = ROUTES.find(([, pattern]) => pattern.test(question))?.[0] ?? null;
  if (route === "moving" && FAILS_TO_CONNECT.test(question)) return null;
  return route === "status" && CANNOT_SIGN_IN.test(question) ? null : route;
};

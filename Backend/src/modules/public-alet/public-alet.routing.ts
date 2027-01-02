import { EXAMPLES } from "./public-alet.examples.js";

/**
 * Questions that have one right place to go. They are recognised by fixed
 * patterns before any search or AI, because a price, a service status, a
 * provider's support or a stolen account must never be answered from a guide
 * that happens to use similar words.
 */
export type AnswerRoute = "security" | "privacy" | "account" | "sales" | "contact" | "plans" | "status" | "trust" | "moving" | "start";

/** Edits needed to turn one word into the other (swapped neighbours are one), or 9 when clearly unrelated. */
export function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length]!;
}

const PROVIDER = String.raw`(?:gmail|google\s+(?:workspace|mail)|g\s?suite|outlook(?:\.com)?|(?:microsoft|office)\s*365|m365|exchange|hotmail|yahoo|zoho|icloud|proton\s?mail|fastmail|imap|pop3?|(?:another|other|my\s+current)\s+(?:email\s+)?provider)`;
const ROUTES: Array<[AnswerRoute, RegExp]> = [
  // First: somebody losing control of an account needs the way back, now.
  ["security", /\b(?:hacked|hijack(?:ed|ing)?|taken over|account takeover|(?:account|mailbox|e-?mails?|mail|password)\b.*\b(?:compromised|stolen|breached|leaked)|(?:some(?:one|body)(?: else)?|stranger|attacker)\s+(?:\w+\s+){0,3}?(?:(?:signed|logged|logging|signing)\s?in(?:to)?|(?:(?:got|broke|is|was)\s+in(?:to)?|accessed|accessing|(?:has|have|had|got|gained)\s+access|using|used|changed|(?:sending|sent)\b.*\bfrom)\b.*\b(?:(?:my|our)|(?:the|an)\s+(?:account|password)))|hackers?\b.*\b(?:my|our)|unauthori[sz]ed\s+(?:access|sign[\s-]?in|log[\s-]?in)|suspicious\s+(?:sign[\s-]?in|log[\s-]?in|activity)|(?:clicked|opened)\b.*\b(?:phishing|suspicious|scam)|(?:lost|stole[n]?)\b.*\b(?:phone|laptop|device)|stole\b.*\b(?:my|our)\s+(?:\w+\s+)?(?:account|password|mailbox|e-?mail)|(?:e-?mails?|messages?|mail)\b.*\bi\s+(?:did\s+not|didn['’]?t|never)\s+(?:send|sent|write|wrote)|(?:phone|laptop|computer|tablet|device)\b.*\bstolen)\b/i],
  ["privacy", /\b(?:delete|erase|wipe|remove|access|export|copy of)\b.*\b(?:my|personal)\s+(?:personal\s+)?(?:data|information)\b|\b(?:gdpr|ccpa)\s+request\b|\b(?:what|which)\b.*\b(?:data|information)\b.*\b(?:about|on)\s+me\b|\bright to be forgotten\b|^(?:please\s+)?forget (?:me|about me|everything about me)\b/i],
  ["account", /^(?:(?:please|alet|hey|hi|hello|(?:can|could|will|would)\s+(?:you|alet|it|this chat))[\s,]+)*(?:read|review|access|look (?:at|in|into|through)|show|find|search|check|open|delete|list|summari[sz]e|send|reply|forward|unlock|reset)\b.*\b(?:my|our)\b|^(?:please\s+)?(?:answer|reply to)\s+(?:this|that|my|the)\s+(?:e-?mail|message)\b|\b(?:can|could)\s+(?:you|it|alet)\s+see\b.*\b(?:my|our)\b|\b(?:what|which)\s+(?:e-?mails?|messages?|mail)\s+did\s+i\b|\b(?:give|tell|show|send)\s+(?:me|us)\s+(?:my|our|the|his|her|their)\s+password\b|\bis\s+(?:my|our)\s+(?:inbox|mailbox|account|e-?mail)\s+(?:connected|active|verified)\b|\bwhere\s+(?:is|are|did)\s+(?:all\s+)?(?:my|our)\s+(?:e-?mails?|messages?|mail|folders?|contacts)\b|\b(?:my|our)\s+(?:e-?mails?|messages?|mail|folders?)\s+(?:is|are|have|has)\s+(?:gone|missing|disappeared|vanished)\b|\b(?:write|send|reply|forward|draft)\b.*\b(?:e-?mails?|messages?|mail)\b.*\b(?:for me|on my behalf)\b/i],
  ["sales", /\b(?:book|request|get|see|want|need|show|have|schedule|arrange|give|ask for)\b.*\bdemo(?:nstration)?\b|\b(?:speak|talk|chat|contact|call|e-?mail|reach|connect)\b(?:\s+\w+){0,5}\s+sales\b/i],
  ["contact", /\bcomplain(?:t|ts|ing)?\b(?!.*\b(?:from|by)\b)|\b(?:get|give|need|want|put|find|have)\b(?:\s+\w+){0,3}\s+(?:human|real person)\b|\byour\s+(?:tele)?phone\s+number\b|\b(?:speak|talk|chat)\b.*\b(?:person|human|someone|agent|representative|sales|support)\b|\b(?:contact|call|email|phone)\s+(?:you|support|sales|the team)\b|\bconnect me (?:to|with)\b.*\b(?:agent|person|human|someone|support|sales|team)\b|\bcustomer\s+(?:support|service|care)\b|\b(?:real|actual)\s+(?:person|human)\b|\bnumber\s+for\s+support\b|^(?:(?:what(?:['’]s| is)|where is|your|the|zoiko(?:\s+mail)?)\s+)*support\s+(?:e-?mail|phone|number|contact|address)(?:\s+(?:address|number))?\s*\??$|^(?:please\s+)?call me\b|\breach\s+(?:you|support|sales|the team)\b/i],
  ["plans", /\b(?:(?<!\b(?:stock|share)\s)prices?|(?:professional|team|business|enterprise)\s+plan|(?:how|where)\b.*\bpay(?!\s?(?:slip|roll|stub))|payment\s+(?:methods?|options?)|credit\s+card|billed|(?:is|are)\s+(?:zoiko(?:\s+mail)?|it|this|alet)\s+free|pricing|costs?|how much(?!\s+(?:storage|space|room|data|mail|e-?mail)\b)|discounts?|quote|refunds?|subscriptions?|(?:free|paid|cheapest)\s+(?:plan|tier|trial|version)|compare\s+(?:the\s+)?plans|(?:which|what)\s+(?:plans?|packages?)|(?:cancel|change|upgrade|downgrade|renew|switch)\b.*\bplan|(?:upgrade|downgrade)\b.*\b(?:account|workspace)|billing|bills?|invoices?)\b|[$€£₹]\s?\d/i],
  ["status", /^(?:why\s+(?:is|does)\s+)?(?:nothing|everything)\s+(?:works?|is\s+(?:working|broken|down))\b|\b(?:broken|wrong|a problem)\s+(?:at|on)\s+your\s+(?:end|side)\b|\b(?:is|are|was|were)\b.*\b(?:down|offline|unavailable|having (?:a )?problems?|not working)\b|\b(?:outages?|uptime|service status|status page|maintenance|incidents?)\b|\bwhen\b.*\b(?:fixed|repair(?:ed|s)?|back up|resolved|working again)\b|\b(?:e-?mails?|mail|messages?)\b.*\b(?:delay(?:ed|s)?|slow)\b|\b(?:delay(?:ed|s)|delay\s+in|slow)\b.*\b(?:e-?mails?|mail|messages?)\b/i],
  ["trust", /\b(?:you\s+(?:protect|secure)\b.*\b(?:data|information)|(?:you|zoiko(?:\s+mail)?|alet)\b.*\b(?:train\b.*\b(?:ai|models?|on\s+(?:my|our))|(?:sell|share)\b.*\b(?:my|our|customer|user)\s+(?:data|information))|soc[\s-]?[123]|iso(?:\s?\/\s?iec)?[\s-]?27\d{3}|hipaa|fedramp|pci(?:\s?dss)?|gdpr|ccpa|certifi(?:ed|cations?|cates?)|complian(?:t|ce)|pen(?:etration)?[\s-]?test(?:s|ing)?|audit reports?|security (?:architecture|practices|measures|certifications?|controls?|review|questionnaire|whitepaper)|data residency|data cent(?:er|re)s?|encrypt(?:ed|ion|s)?|sub-?processors?|how\s+(?:secure|safe)|(?:is|are)\s+(?:zoiko(?:\s+mail)?|alet|(?:my|our|the|your)\s+(?:data|e-?mails?|mail|messages?|information|service|product|platform)|it|you)\s+(?:\w+\s+)?(?:secure|safe|private)(?!\s+to\b)|where\s+are\s+your\s+servers|where\b.*\bdata\b.*\b(?:stored|kept|held|hosted))\b/i],
  ["moving", new RegExp(String.raw`\b(?:leave|leaving|quit|quitting|from|across from)\s+${PROVIDER}\s*(?:$|[?.!]|\b(?:and|to|for)\b)|\b(?:can|could|do|does|will|is|are)\s+(?:you|it|zoiko(?:\s+mail)?)\s+(?:able to\s+)?host(?:ing)?\b|\b(?:support(?:s|ed)?|compatible|works?|use|using|connect|link|add|integrate|import|migrate|move|transfer|bring|switch|sync|keep|replaces?)\b.*\b${PROVIDER}\b|\b${PROVIDER}\b.*\b(?:support(?:ed)?|compatible|works?|connect|import|migrate|move|transfer|sync)\b|\b(?:import|migrat(?:e|ion|ing)|transfer|move|bring)\b.*\b(?:old|existing|past|history|e-?mails?|mail|messages?|mailbox(?:es)?|calendars?)\b|\bmigrat(?:e|ion|ing)\b|\b(?:which|what)\b.*\be-?mail\s+providers?\b`, "i")],
  ["start", /\b(?:sign(?:ing)?[\s-]?up|get(?:ting)? started|creat(?:e|ing)\s+(?:an?\s+|my\s+|our\s+)?(?:new\s+)?(?:organi[sz]ation\s+|zoiko(?:\s+mail)?\s+)?(?:workspace|account)|open(?:ing)?\s+an\s+account|start(?:ing)?\s+(?:to use|using)|user\s+registration|set\s?-?up\s+path|want\s+to\s+join|(?:was|were|been|am)\s+invited(?!\b.*\b(?:meeting|event|call))|(?:accept|got|received|have|use)\s+(?:an?\s+|my\s+|the\s+)?invit(?:e|ation)|join\s+(?:an?\s+|my\s+|the\s+)?(?:\w+\s+)?workspace)\b/i],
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

const HOW = /^(?:(?:hi|hello|hey|please)[\s,]+)*(?:how\s+(?:do|can|to|should|would)\b|steps\b|what\s+happens\b|learn\b|show me how\b)/i;
/** This chat cannot do it, but a guide says who can. */
const CLOSES_ACCOUNT = /\b(?:delete|close|remove|deactivate|cancel)\s+(?:my|our|the)\s+(?:\w+\s+){0,3}?(?:account|workspace|organi[sz]ation)\b/i;
/** The connection guide covers Google and Microsoft only. */
const OTHER_PROVIDER = /\b(?:yahoo|zoho|icloud|proton\s?mail|fastmail|imap|pop3?|exchange|another|other)\b/i;

/**
 * Questions about how something is done, which a guide answers with its steps.
 * The screen is for when it does not. What is supported stays on the screen.
 */
export const guideAnswers = (route: AnswerRoute, question: string): boolean =>
  (route === "account" && CLOSES_ACCOUNT.test(question)) ||
  (route === "start" && /\binvit|\b(?:workspace|organi[sz]ation|company)\b/i.test(question)) ||
  (route === "moving" &&
    ((HOW.test(question) && /\b(?:connect|link|add)\w*\b/i.test(question) && !OTHER_PROVIDER.test(question)) ||
      /\b(?:how\s+long|legal\s+hold|checklist|prepare|before|left\s+behind|difference)\b|\b(?:calendars?|contacts?|rules)\b.*\b(?:move|copy|copied|come|transfer|migrate)\b|\bplan(?:ning)?\s+(?:an?|the|our|my)\b/i.test(question)));

/** A Google or Microsoft account used to get in, not a mailbox to connect. */
const TO_SIGN_IN = /\b(?:log|sign)[\s-]?(?:in|on)\b/i;

/** One email put somewhere else in the mailbox, not mail brought over from another provider. */
const WITHIN_MAILBOX = /\b(?:to|into)\s+(?:(?:another|an?|the|my|its)\s+)?(?:other\s+|new\s+)?(?:folder|inbox|archive|spam|trash|label|calendar|contacts|tasks)\b/i;
const FROM_ELSEWHERE = new RegExp(String.raw`\b(?:import|migrat\w*|transfer)\b|\b${PROVIDER}\b`, "i");

/** Asks how something works, though it is worded like an order to the chat. */
const NOT_AN_ORDER = /^(?:send|reply)\s+from\b|^check\b.*\b(?:my|our)\s+domain\b|^check\s+(?:if|whether|that)\b|^send\b.*\b(?:tomorrow|tonight|later|next\s+(?:week|month|\w+day)|on\s+\w+day)\b|^can\s+(?:the\s+)?ai\b.*\bin the app\b|^forward\b.*\bautomatically\b|^show\b.*\b(?:calendar|diary|schedule)\s+to\b/i;

/** Looking for an email that mentions an invoice is not a question about our prices. */
const FINDS_MAIL = /\b(?:find|search|look(?:ing)?\s+for)\b.*\b(?:e-?mails?|messages?)\b/i;

/** How often each word is used in the example questions, for putting typing mistakes right. */
const VOCABULARY = new Map<string, number>();
for (const word of Object.values(EXAMPLES).join(" ").toLowerCase().match(/[a-z]{4,}/g) ?? []) VOCABULARY.set(word, (VOCABULARY.get(word) ?? 0) + 1);
for (const word of ["unauthorized", "unauthorised", "certified", "certification", "hijacked", "breached"]) VOCABULARY.set(word, VOCABULARY.get(word) ?? 1);

/** Every word the screens are recognised by. "bill" is not a mistyped "bell", and "stole" is not "stolen". */
const RECOGNISED = new Set(
  ROUTES.flatMap(([, pattern]) => pattern.source.replace(/\\[a-zA-Z]/g, " ").match(/[a-z]{3,}(?:\?|\[n\]\?)?/g) ?? [])
    .flatMap((word) => (word.endsWith("[n]?") ? [word.slice(0, -4), `${word.slice(0, -4)}n`] : word.endsWith("?") ? [word.slice(0, -2), word.slice(0, -1)] : [word])),
);

/** Everyday words that are one letter from a word above, and are not mistakes: "contract" is not "contact". */
const REAL_WORDS = new Set(
  `able sees logs unsent hold uses done tabs above ages also answer answers apple approve area arrived audio aunt auth auto back ball banana band bank base bath beach bear beat bell belt
  best bike bird bite blow blue boat body bold bone boot born both bounded bowl brand bread bring broad brown bull burn busy cable cake calm camp cancel
  cards care cart case cash cast cats cause cave cell chain chair charge chart cheap chess chip choose circle city class clear clock close cloud coach
  coat cold color colour content contract cook cool cope copper core corn cost count court cover crash cream crew cricket crop cross crowd cure curve
  daily dark date dead deal dear decide decision deep deny desk dial diet dinner dish door dose draw dream dress drive drop dust duty each earn east
  easy edge eight else empty enter equal even exist extra face fact fair fall false fans farm fast fear feed feel fees fell felt field fill film fine
  fire firm fish five flat flight flow food foot form fort four free fresh fuel full fund gain game gate gave gear gift girl give given glad glass goal
  gold golf gone gray green grew grow guest gulf hair half hall hand hang hard harm hate haven head hear heat heavy held hill hire hold hole holy home
  homework hope horse hotel house huge hurt idea inch instruction into iron item joke jump jury just keen kept kick kind king knew lack lady laid lake
  land lane large laugh lead leaf league lean left lens less lets level lift light limit lips live load loan local lock logic logo long looked loose
  lord lose loss lots loud love lower luck lunch made main make male many march mark marry mass match math meal mean meat menu mere metal mild milk mind
  mine miss mistakes mixed mode model month mood moon most mouse mouth movie much music must near neck need nest news nice night nine none north nose
  noted novel nurse oral other ours over pack paid pain pair pale palm pane panel paper park part party past path peace peach peak phase piece pilot
  pink pipe pitch pizza place plain plane plant plate play please plot plug plus poem point pool poor port pose post pound pour power pray present press
  price pride prime prior prize profile program proof proud prove provided pull pure push queen quick quiet quite race radio rail rain raise range rare
  rate reach ready real rear recipe rent reserved rest rice rich ride ring rise risk river road rock role roll roof rose rough round route royal rule
  rural rush safe sail sale salt same sand sauce save scale scene scope score seat seed seek seem seen self sell sense serve seven shape share sheep
  sheet shelf shell shift ship shirt shock shoe shoot shop shore short shot should shout shown sick sides sight silly since sing sink site size skin
  sleep slept slice slide slip slot slow small smart smell smile smoke snow soap social soft soil sold sole solid solve some song soon sort soul sound
  soup south space spare speed spend spent sport spot spread spring stable staff stage stand stars state stays steal steam steel steep stick still stock
  stone stood stops store storm story strange street stress strict strike string strong study stuff style sugar suit summarise summer super supplied
  sweet swim table tables tabs take tale tall tank tape task taste taught teach tell temple tend tent term terms test text than thank that theirs them
  then these they thick thin thing think third this those though three threw throw tight till time tiny tired title toll tone took tool tools tooth tour
  tower town toys track trade train travel treat tree trial tribe trick tried trip true trust truth tube tune turn twice twin type ugly uncle under
  union unit until upon upper urban urge used usual vague valid value vary vast very vice video view vital voice vote wage wait walk wall warm warn wash
  waste watch water wave weak wealth wear weather wedding week weigh well went were west what wheat wheel when where which while white whole whose wide
  wife wild will wind wine wing wins winter wire wise wish with woke wood word wore world worry worse worst worth would wound wrap write wrong yard year
  yellow young youth zero`.split(/\s+/),
);
/** The word without its ending, so that "events" is not taken for a mistyped "event". */
const stem = (word: string) => word.replace(/(?:ies|es|ed|s|d|y|e)$/, "");

/** The example questions each word is in, to tell which word fits beside the others. */
const ASKED_WITH = new Map<string, Set<number>>();
Object.values(EXAMPLES).flatMap((line) => line.toLowerCase().split(" | ")).forEach((question, i) => {
  for (const word of question.match(/[a-z]+/g) ?? []) ASKED_WITH.set(word, (ASKED_WITH.get(word) ?? new Set()).add(i));
});
/** "how much spae is left" means space, though spam is the commoner word. Rare shared words count most. */
function fits(candidate: string, others: string[]): number {
  const mine = ASKED_WITH.get(candidate) ?? new Set<number>();
  return others.reduce((sum, other) => {
    const theirs = ASKED_WITH.get(other);
    return theirs ? sum + [...theirs].filter((i) => mine.has(i)).length / theirs.size : sum;
  }, 0);
}

/**
 * A three-letter word is one letter from too many others to guess at. It is
 * put right only when one example question has the longer word and every other
 * word that was typed: "is it sae" is "is it safe".
 */
function shortWord(word: string, question: string): string {
  const typed = word.toLowerCase();
  if (ASKED_WITH.has(typed) || RECOGNISED.has(typed)) return word;
  const others = (question.toLowerCase().match(/[a-z]+/g) ?? []).filter((other) => other !== typed);
  if (others.length < 2) return word;
  const near = [...VOCABULARY.keys()].filter(
    (known) => known.length === 4 && known[0] === typed[0] && distance(typed, known) === 1 && [...ASKED_WITH.get(known) ?? []].some((i) => others.every((other) => ASKED_WITH.get(other)?.has(i)))
  );
  return near.length === 1 ? near[0]! : word;
}

/** The question with single typing mistakes put right, so that one does not lose the hacked-account screen. */
export const spelled = (question: string): string =>
  question.replace(/\bsin(?=[\s-](?:in|up|out)\b)/gi, "sign").replace(/\p{L}{3,}/gu, (word) => {
    if (word.length === 3) return shortWord(word, question);
    const typed = word.toLowerCase();
    if (VOCABULARY.has(typed) || RECOGNISED.has(typed) || REAL_WORDS.has(typed.replace(/s$/, "")) || REAL_WORDS.has(typed)) return word;
    const near = [...VOCABULARY].filter(([known]) => known[0] === typed[0] && distance(typed, known) === 1);
    if (stem(typed).length > 3 && near.some(([known]) => stem(known) === stem(typed))) return word;
    if (near.length < 2) return near[0]?.[0] ?? word;
    const others = (question.toLowerCase().match(/[a-z]+/g) ?? []).filter((other) => other !== typed);
    return near.map(([known, count]) => ({ known, count, fit: fits(known, others) })).sort((a, b) => b.fit - a.fit || b.count - a.count)[0]!.known;
  });

const IT = String.raw`(?:it|this|that|them|these|those|one)`;
const ASKS = String.raw`(?:(?:hi|hello|hey|please|pls|plz)[\s,]+)*(?:(?:how\s+(?:do|can|to|would|should)|(?:i\s+)?(?:want|need|have|would like)|can|is there a way|want|help me)\s+(?:i\s+|to\s+|you\s+)*)?`;
/**
 * Questions that leave out what they are about, with the guides they most
 * often mean. The visitor is asked which, because picking one is a guess.
 */
const VAGUE: Array<[RegExp, string[]]> = [
  [new RegExp(`^${ASKS}(?:delete|remove|get rid of|undelete|restore)(?:\\s+${IT})?[\\s?.!]*$`, "i"), ["delete-and-restore-mail", "change-or-delete-an-event", "change-or-delete-a-contact"]],
  [new RegExp(`^${ASKS}(?:change|edit|update|fix)(?:\\s+${IT})?[\\s?.!]*$`, "i"), ["change-or-delete-an-event", "mail-settings-and-signature", "profile-name-and-photo"]],
  [new RegExp(`^${ASKS}(?:share|send)(?:\\s+${IT})?[\\s?.!]*$`, "i"), ["write-and-send", "attach-files", "share-your-calendar"]],
  [new RegExp(`^${ASKS}(?:add|invite)\\s+(?:someone|somebody|a person|people|a user|another person)[\\s?.!]*$`, "i"), ["invite-people", "manage-contacts", "create-a-shared-inbox"]],
  [new RegExp(`^${ASKS}(?:add|create|make|set up)(?:\\s+(?:${IT}|an?|the|new|a new))?[\\s?.!]*$`, "i"), ["create-calendar-events", "add-and-finish-tasks", "create-an-email-address"]],
  [new RegExp(String.raw`^(?:(?:hi|hello|hey|please|pls|plz|help|sorry)[\s,]+)*(?:(?:it|this|that|something)(?:\s*['’]?s|\s+is|\s+does|\s+has)?\s*)?(?:(?:is\s+)?not\s+work(?:ing|s)?|(?:does|is)n['’]?t\s+work(?:ing)?|doesnt\s+work|won['’]?t\s+work|stopped\s+working|(?:is\s+)?broken|(?:an?\s+)?(?:error|problem|issue)|i\s+(?:have|got)\s+(?:an?\s+)?(?:error|problem|issue))(?:\s+(?:for me|again|at all|now|today))*[\s?.!]*$`, "i"), ["cannot-sign-in", "cannot-send", "cannot-receive"]],
];
export const vagueAbout = (question: string): string[] | null => VAGUE.find(([pattern]) => pattern.test(spelled(question.trim())))?.[1] ?? null;

/** "Can I use it on my phone and is it free" is two questions, with an answer in two places. */
export const questionsIn = (message: string): string[] =>
  message
    .split(/\?+\s*(?:and\s+|also\s+)*|\s*,?\s+(?:and|also|plus)\s+(?:also\s+)?(?=(?:how|what|where|when|who|why|which|can|could|do|does|is|are|will)\b)/i)
    .map((part) => part.trim())
    .filter((part) => part.split(/\s+/).length > 2);

export const routeFor = (asked: string): AnswerRoute | null => {
  const question = spelled(asked.trim());
  const route = ROUTES.find(([, pattern]) => pattern.test(question))?.[0] ?? null;
  if (route === "account" && NOT_AN_ORDER.test(question)) return null;
  if (route === "plans" && FINDS_MAIL.test(question)) return null;
  if (route === "moving" && WITHIN_MAILBOX.test(question) && !FROM_ELSEWHERE.test(question)) return null;
  if (route === "moving" && /\bbring\b.*\bback\b/i.test(question)) return null;
  if (route === "moving" && (FAILS_TO_CONNECT.test(question) || TO_SIGN_IN.test(question))) return null;
  return route === "status" && CANNOT_SIGN_IN.test(question) ? null : route;
};

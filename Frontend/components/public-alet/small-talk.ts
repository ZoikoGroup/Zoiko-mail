/** A message that is only a greeting or the like, and needs no source to answer. */
export type SmallTalk = "hello" | "about" | "thanks" | "bye" | "kind" | "upset" | "unclear";

const HELLO = "(?:hi+|hey+|hiya|hell?o+|howdy|greetings|namaste|good (?:morning|afternoon|evening|day))";
const NAMES = "(?:there|alet|team|all|everyone|again|zoiko(?: mail)?)";
const HOW = "(?:how are (?:you|u)(?: doing)?(?: today)?|hows it going|how is it going|whats up)";
const THANKS = "(?:thanks|thank (?:you|u)|thankyou|thx|ty)(?: (?:so much|very much|a lot|again))?";
const FINE = "(?:ok|okay|great|good|cool|nice|perfect|got it|awesome)";
const ABOUT = "(?:(?:who|what) are you|what(?: is|s) your name|are you (?:an? )?(?:real|human|person|robot|bot|ai)(?: person)?|what (?:can|do(?:es)?) (?:you|alet|this chat(?:bot)?|this bot) do|(?:who|what) is (?:alet|this chat(?:bot)?|this bot)|(?:please )?help(?: me)?(?: please)?|i need (?:some )?help|(?:can|could) you help(?: me)?|how can you help(?: me)?)";
const BYE = "(?:bye+(?: bye+)?|goodbye|good night|see (?:you|ya)(?: later)?)";

const KIND = "(?:i (?:really )?(?:love|like) (?:you|u|this)(?: so much)?|(?:you|u) (?:are|r|re) (?:so |very |really )?(?:great|good|nice|awesome|amazing|helpful|smart|the best)|(?:good|great|nice) (?:job|work|bot))";
const UPSET = "(?:(?:(?:you|u|this|it|this (?:chat|bot|chatbot)|alet) (?:are|r|re|is|s) |youre |ur )?(?:so |very |really |totally |just )?(?:useless|stupid|dumb|terrible|rubbish|bad bot|not helpful|unhelpful|no help|not helping(?: me)?|a waste of time|hopeless)|(?:that|this|it) (?:did ?nt|did not|does ?nt|does not) help(?: me)?(?: at all)?|(?:that|this) is (?:wrong|not what i (?:asked|meant|wanted))|not what i (?:asked|meant|wanted)(?: for)?|wrong answer|(?:you|u) (?:do ?nt|dont|do not) understand(?: me)?)";

// The whole message has to be small talk: "Hi, how do I add a domain?" is a question.
const TALK: Array<[SmallTalk, RegExp]> = [
  ["about", new RegExp(`^(?:${HELLO} )?(?:${NAMES} )?${ABOUT}$`)],
  ["hello", new RegExp(`^(?:${HELLO}(?: ${NAMES})*(?: ${HOW})?|${HOW})$`)],
  ["bye", new RegExp(`^(?:(?:${FINE} )?${THANKS} )?${BYE}(?: ${NAMES})*$`)],
  ["kind", new RegExp(`^${KIND}(?: ${NAMES})*$`)],
  ["upset", new RegExp(`^(?:(?:no|oh|ugh) )*${UPSET}$`)],
  ["thanks", new RegExp(`^(?:${FINE}|(?:${FINE} )?${THANKS}(?: ${NAMES})*)$`)],
];

export function smallTalk(message: string): SmallTalk | null {
  // Only signs, such as "??".
  if (!/[a-z0-9\u00c0-\ud7ff]/i.test(message)) return "unclear";
  const words = message
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[\s!?.,:;()~*-]+/g, " ")
    // Emoji at the end of a greeting. Letters of any language are left alone.
    .replace(/[\u2600-\u27bf\ufe0f\ud83c-\ud83e\udc00-\udfff]/g, "")
    .trim();
  return TALK.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

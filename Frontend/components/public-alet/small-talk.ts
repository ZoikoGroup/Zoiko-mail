/** A message that is only a greeting or the like, and needs no source to answer. */
export type SmallTalk = "hello" | "about" | "thanks" | "bye";

const HELLO = "(?:hi+|hey+|hiya|hell?o+|howdy|greetings|namaste|good (?:morning|afternoon|evening|day))";
const NAMES = "(?:there|alet|team|all|everyone|again|zoiko(?: mail)?)";
const HOW = "(?:how are (?:you|u)(?: doing)?(?: today)?|hows it going|how is it going|whats up)";
const THANKS = "(?:thanks|thank (?:you|u)|thankyou|thx|ty)(?: (?:so much|very much|a lot|again))?";
const FINE = "(?:ok|okay|great|good|cool|nice|perfect|got it|awesome)";
const ABOUT = "(?:(?:who|what) are you|what(?: is|s) your name|are you (?:an? )?(?:real|human|person|robot|bot|ai)(?: person)?|what (?:can|do(?:es)?) (?:you|alet|this chat(?:bot)?|this bot) do|(?:who|what) is (?:alet|this chat(?:bot)?|this bot)|(?:please )?help(?: me)?(?: please)?|i need (?:some )?help|(?:can|could) you help(?: me)?|how can you help(?: me)?)";
const BYE = "(?:bye+(?: bye+)?|goodbye|good night|see (?:you|ya)(?: later)?)";

// The whole message has to be small talk: "Hi, how do I add a domain?" is a question.
const TALK: Array<[SmallTalk, RegExp]> = [
  ["about", new RegExp(`^(?:${HELLO} )?(?:${NAMES} )?${ABOUT}$`)],
  ["hello", new RegExp(`^(?:${HELLO}(?: ${NAMES})*(?: ${HOW})?|${HOW})$`)],
  ["bye", new RegExp(`^(?:(?:${FINE} )?${THANKS} )?${BYE}(?: ${NAMES})*$`)],
  ["thanks", new RegExp(`^(?:${FINE}|(?:${FINE} )?${THANKS}(?: ${NAMES})*)$`)],
];

export function smallTalk(message: string): SmallTalk | null {
  const words = message
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[\s!?.,:;()~*-]+/g, " ")
    // Emoji at the end of a greeting. Letters of any language are left alone.
    .replace(/[\u2600-\u27bf\ufe0f\ud83c-\ud83e\udc00-\udfff]/g, "")
    .trim();
  return TALK.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

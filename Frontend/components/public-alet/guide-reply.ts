import type { Article } from "./api";

/** Part of a published guide, word for word, chosen to answer a question. */
export interface GuideReply {
  title: string;
  lines: Array<{ text: string; general: boolean }>;
  steps: string[];
}

const SMALL = new Set("a an the and or of to in on for with is are was do does did can could will would i my me you your it its what which who how much many long big where when why this that from by at be have has get".split(" "));
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !SMALL.has(w)).map((w) => w.replace(/^e?mails?$/, "mail").replace(/(ments?|ings?|ed|es|s|e)$/, ""));

/** Asks for a fact, not for how to do something. */
const FACT = /^\s*(?:what(?!\s+(?:should|can|do|must)\s+(?:i|we)\b)|which|who|does|do|is|are|can|how\s+(?:much|many|long|big|large|often))\b/i;

/** Asks for an amount, so a sentence with a number in it is the likely answer. */
const AMOUNT = /\b(?:how\s+(?:much|many|long|big|large|often)|size|limit|maximum|max)\b/i;

/**
 * An answer without AI: the steps for "how do I", and otherwise the sentences
 * that share the most with the question. Nothing is reworded.
 */
export function guideReply(question: string, article: Article): GuideReply {
  const { title, paragraphs, background, steps } = article;
  if (steps.length > 0 && !FACT.test(question)) return { title, lines: [], steps };
  const asked = new Set(words(question));
  const lines = [...paragraphs.map((text) => ({ text, general: false })), ...background.map((text) => ({ text, general: true }))].map((line, at) => ({
    ...line,
    at,
    score:
      new Set(words(line.text).filter((w) => asked.has(w))).size +
      // "DKIM signs each message" is about DKIM; one that only mentions it is not.
      (words(line.text).slice(0, 2).some((w) => asked.has(w)) ? 0.5 : 0) +
      (AMOUNT.test(question) && /\d/.test(line.text) ? 2 : 0),
  }));
  if (lines.length === 0) return { title, lines: [], steps };
  const most = Math.max(...lines.map((l) => l.score));
  // A yes or no needs its conditions as well.
  const near = /^\s*(?:does|do|is|are|can)\b/i.test(question) ? 1.5 : 0;
  const chosen = most > 0 ? lines.filter((l) => l.score > 0 && l.score >= most - near) : lines;
  return { title, lines: chosen.slice(0, 3).map(({ text, general }) => ({ text, general })), steps: [] };
}

/**
 * Checks one AI-written sentence against the published item it names.
 *
 * Deliberately simple and strict. It compares words, so it can refuse a fair
 * paraphrase; the visitor is then shown the guide itself, which is a good
 * answer. What it must not do is let through a number, promise or reversed
 * meaning that the source does not contain.
 */
export interface SourceUnit {
  text: string;
  /** General background, not a statement about Zoiko Mail. */
  general: boolean;
  /** Which of the guide's numbered steps it belongs to, from 1. */
  step?: number;
}

const STOP = new Set(
  "a an the and or but if then so as at by for from in into of on to with without is are was were be been being it its this that these those you your they their them he she we our us will would can could may might must should do does did have has had there here when where which who what how also just than more most such only about after before while through not no nor never cannot".split(" ")
);
const NEGATIVE = /\b(?:not|no|never|cannot|can't|don't|doesn't|isn't|aren't|won't|without|unable|neither|nor|none)\b/i;
/** A change in any of these changes what is being promised. */
const PROMISES =
  /^(?:certif|complian|compl|guarant|soc|iso|hipaa|gdpr|pci|audit|encrypt|secur|unlimit|free|instant|automat|always|all|every|only|any|fully|complet|zero|best|100|support|availab|includ|migrat|host|integrat|realtime|backup|restor|delet|permanent|private|anonym|legal|insur|sla|uptime)/;

/**
 * Limits a source may state, and the words that keep them. A sentence that
 * leaves one out promises more than was published.
 */
const LIMITS: Array<[RegExp, RegExp]> = [
  [/\b(?:planned|upcoming|roadmap|coming soon|in (?:the )?future)\b/i, /\b(?:planned|upcoming|roadmap|coming|future|not yet)\b/i],
  [/\b(?:beta|preview|experimental|early access|trial)\b/i, /\b(?:beta|preview|experimental|early access|trial)\b/i],
  [/\b(?:only|limited to|restricted to|up to|at most)\b/i, /\b(?:only|limited|restricted|up to|at most|just)\b/i],
  [/\b(?:if|unless|provided that|as long as)\b/i, /\b(?:if|unless|provided|as long as|when|once|where)\b/i],
  [/\b(?:requires?|must|needs? to)\b/i, /\b(?:requires?|required|must|needs?|needed|have to|has to)\b/i],
  [/\b(?:plans?|edition|tier|enterprise|premium)\b/i, /\b(?:plans?|edition|tier|enterprise|premium)\b/i],
  [/\b(?:may|might|sometimes|usually|some)\b/i, /\b(?:may|might|can|could|sometimes|usually|often|some)\b/i],
];

const FORBIDDEN: Array<[string, RegExp]> = [
  ["address", /https?:|www\.|\b[\w.-]+@[\w-]+\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|app|dev|info|in|uk)\b/i],
  ["markup", /[<>`*_#|[\]{}]/],
  // eslint-disable-next-line no-control-regex
  ["characters", /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/],
  ["first-person", /\b(?:I|I'm|I've|I'll|me|my)\b/],
];

const words = (text: string): string[] => text.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}]+/gu) ?? [];
const stem = (word: string) => word.replace(/(?<=.{3})(?:ings?|ed|es|ly|s|e)$/, "");
const meaning = (text: string) => words(text).filter((w) => !STOP.has(w)).map(stem);

/** Whether a sentence says over again what an earlier one said. */
export function repeats(text: string, earlier: string): boolean {
  const said = new Set(meaning(earlier));
  const now = [...new Set(meaning(text))];
  return now.filter((w) => said.has(w)).length >= now.length * 0.8;
}

export interface Verdict {
  /** Null when it may be shown, otherwise a short reason for the log. */
  problem: string | null;
  /** Rests on background that is not about Zoiko Mail. */
  general: boolean;
  step: number | null;
}
const refused = (problem: string): Verdict => ({ problem, general: false, step: null });

export const checkSentence = (text: string, units: SourceUnit[] | undefined): string | null => judgeSentence(text, units).problem;

export function judgeSentence(text: string, units: SourceUnit[] | undefined): Verdict {
  if (!units?.length) return refused("unknown-source");
  if (text.length < 3 || text.length > 400) return refused("length");
  for (const [reason, pattern] of FORBIDDEN) if (pattern.test(reason === "first-person" ? withoutLabels(text, units) : text)) return refused(reason);

  const claimed = [...new Set(meaning(text))];
  if (claimed.length === 0) return refused("empty");

  // A sentence may join two neighbouring statements, not distant ones.
  const windows = units.flatMap((unit, i) => {
    const next = units[i + 1];
    return next && next.general === unit.general ? [[unit], [unit, next]] : [[unit]];
  });
  const scored = windows.map((parts) => {
    const found = new Set(parts.flatMap((p) => meaning(p.text)));
    return { parts, found, score: claimed.filter((w) => found.has(w)).length / claimed.length };
  });
  const top = Math.max(...scored.map((w) => w.score));
  if (top < 0.6) return refused("unsupported");

  // Any equally good match may vouch for it, the shortest first.
  const verdicts = scored
    .filter((w) => w.score === top)
    .sort((a, b) => a.parts.length - b.parts.length)
    .map(({ parts, found }): Verdict => ({ problem: problemWith(text, parts, found), general: parts[0]!.general, step: parts[0]!.step ?? null }));
  const verdict = verdicts.find((v) => v.problem === null) ?? verdicts[0]!;
  return verdict.problem === null && strangeName(text, units) ? refused("name") : verdict;
}

/** Without names such as "Remember me", where the guide has the same capitalised name. */
function withoutLabels(text: string, units: SourceUnit[]): string {
  const source = units.map((u) => u.text).join(" ");
  return text.replace(/\b\p{Lu}\p{L}+ (?:me|my)\b/gu, (name) => (new RegExp(`\\b${name}\\b`).test(source) ? "" : name));
}

/** A name in the sentence that the item does not contain, such as a misspelt "Zoiko". */
function strangeName(text: string, units: SourceUnit[]): boolean {
  const known = new Set([...words(units.map((u) => u.text).join(" ")), "zoiko", "mail", "alet"]);
  const names = [...text.matchAll(/(?<=[\p{L}\p{N},;)] )\p{Lu}[\p{L}\p{N}]+|^Z\p{L}+(?= Mail\b)/gu)].map((m) => m[0].toLowerCase());
  return names.some((name) => !known.has(name));
}

/** Refused for being loose or incomplete, not for saying something else. */
const LOOSE = ["unsupported", "limit", "name"];

/**
 * The published sentence that a loosely written one was about, word for word,
 * or null when it is not clearly about one.
 */
export function publishedWording(text: string, problem: string, units: SourceUnit[] | undefined): SourceUnit | null {
  if (!units || !LOOSE.includes(problem)) return null;
  const claimed = [...new Set(meaning(text))];
  let best: SourceUnit | null = null;
  let most = 0.5;
  for (const unit of units) {
    const found = new Set(meaning(unit.text));
    const score = claimed.filter((w) => found.has(w)).length / claimed.length;
    if (score > most || (score === most && !best)) [best, most] = [unit, score];
  }
  return best;
}

function problemWith(text: string, parts: SourceUnit[], found: Set<string>): string | null {
  const source = parts.map((p) => p.text).join(" ");
  if (words(text).some((w) => /\d/.test(w) && !words(source).includes(w))) return "number";
  if (words(text).some((w) => PROMISES.test(w) && !STOP.has(w) && !found.has(stem(w)))) return "promise";
  if (words(text).some((w) => ["all", "any", "every", "always", "only"].includes(w) && !words(source).includes(w))) return "promise";
  if (LIMITS.some(([states, keeps]) => states.test(source) && !keeps.test(text))) return "limit";
  if (NEGATIVE.test(text) !== NEGATIVE.test(source)) return "reversed";
  if (parts[0]!.general && /\bzoiko\b|\b(?:we|our|us)\b/i.test(text)) return "general-as-product";
  return null;
}

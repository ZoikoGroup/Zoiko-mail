import { parse, spans, type Block } from "./answer-markdown";

/** An email to start the composer with. */
export interface StartingEmail {
  subject: string;
  html: string;
  /** The same email as plain text, for the message's text version. */
  text: string;
}

/** "Subject: …" as Alet writes it, in the languages it is most often asked for. */
const SUBJECT = /^(?:subject(?: line)?|betreff|objet|asunto|oggetto|assunto|onderwerp|விஷயம்|பொருள்|विषय|件名|主题|主旨)\s*[:：]\s*(.*)$/i;
/** The label Alet puts above the email itself. */
const BODY_LABEL = /^(?:e-?mail\s+)?(?:body|message)\s*:\s*/i;
/** A draft Alet put in a code box is still an email; a program is not. */
const TEXT_BOX = /^(|text|txt|plaintext|markdown|md|email)$/i;

const plain = (text: string) => text.replace(/\*\*|__/g, "").trim();
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const linesOf = (block: Block) => (block.kind === "p" ? block.text.split("\n").map(plain) : []);

/** The subject a block opens with, or null. */
function subjectOf(block: Block): string | null {
  if (block.kind !== "p" && block.kind !== "h") return null;
  return SUBJECT.exec(plain(block.text.split("\n")[0]!))?.[1] ?? null;
}

/** "Hi John," or "Best regards,": a few words and a comma, whatever the language. */
const isSalutation = (line: string | undefined) => line !== undefined && /[,，]$/.test(line) && wordCount(line) <= 5;

/** A few words on each line: a sign-off with the name, role and company under it. */
const isSignOff = (block: Block) => {
  const lines = linesOf(block);
  return isSalutation(lines[0]) && lines.every((line) => wordCount(line) <= 8);
};

/** "Feel free to customize this draft!": a sentence, where only names belong. A P.S. is the email's own. */
const isRemark = (block: Block) =>
  block.kind === "p" && wordCount(block.text) >= 5 && /[.!?:]["'”’)*]*$/.test(block.text.trim()) && !/^\W*p\.?\s?s\b/i.test(block.text);

/** What stands before the email is Alet introducing it, rather than an answer of its own. */
const isIntroduction = (blocks: Block[]) =>
  blocks.length <= 3 &&
  blocks.every((block) => block.kind === "hr" || block.kind === "h" || (block.kind === "p" && block.text.length <= 300));

/** Where the email signs off, or -1. Something has been said by then: until it has, a few words and a comma are the greeting. */
function signOffAt(blocks: Block[]): number {
  const says = (block: Block) => (block.kind === "p" ? !isSalutation(linesOf(block).pop()) : block.kind !== "h" && block.kind !== "hr");
  return blocks.map((block, i) => isSignOff(block) && blocks.slice(0, i).some(says)).lastIndexOf(true);
}

/** The email without what Alet says to the member after its sign-off. */
function withoutRemarks(blocks: Block[]): Block[] {
  const signOff = signOffAt(blocks);
  if (signOff === -1) return blocks;
  let end = blocks.length;
  while (end > signOff + 1 && (blocks[end - 1]!.kind === "hr" || isRemark(blocks[end - 1]!))) end -= 1;
  // A remark or two. More than that is part of what was written.
  return blocks.slice(end).filter((block) => block.kind !== "hr").length <= 2 ? blocks.slice(0, end) : blocks;
}

/**
 * The email in an answer. Alet usually wraps one up: "Here's a draft:", a
 * subject line, the email, and "Feel free to customize it". The subject goes
 * to the Subject field, and what Alet says to the member is left out, as it is
 * not for the person the email goes to.
 *
 * Only when that is unmistakable. Any other answer (a summary, a list, two
 * versions to choose from) is taken whole.
 */
function emailIn(answer: Block[]): { subject: string; blocks: Block[] } {
  const all = answer.flatMap((block) =>
    block.kind === "code" && TEXT_BOX.test(block.lang) && SUBJECT.test(plain(block.text.trim().split("\n")[0]!)) ? parse(block.text.trim()) : [block]
  );
  const whole = { subject: "", blocks: answer };
  const subjects = all.map((block, i) => (subjectOf(block) === null ? -1 : i)).filter((i) => i !== -1);

  if (subjects.length === 1) {
    const at = subjects[0]!;
    if (!isIntroduction(all.slice(0, at))) return whole;
    // What follows the subject in its own paragraph belongs to the email.
    const under = all[at]!.kind === "p" ? (all[at] as { text: string }).text.split("\n").slice(1) : [];
    let subject = subjectOf(all[at]!)!;
    if (!subject) subject = plain(under.shift() ?? "");
    let body: Block[] = all.slice(at + 1);
    if (under.length) body.unshift({ kind: "p", text: under.join("\n") });
    while (body[0]?.kind === "hr") body.shift();
    const first = body[0];
    if (first && (first.kind === "p" || first.kind === "h") && BODY_LABEL.test(plain(first.text))) {
      // "**Body:**" on a line of its own, or in front of the first words.
      const rest = first.text.replace(/^[*_]*[^:]*:[*_]*\s*/, "");
      body = rest ? [{ ...first, text: rest }, ...body.slice(1)] : body.slice(1);
    }
    body = withoutRemarks(body);
    // Set between two lines: the second one ends the email.
    if (all[at - 1]?.kind === "hr") {
      const close = body.map((block) => block.kind).lastIndexOf("hr");
      if (close > 0 && body.slice(close + 1).every(isRemark)) body = body.slice(0, close);
    }
    return body.length ? { subject: subject.replace(/^["“]|["”]$/g, "").slice(0, 200), blocks: body } : whole;
  }

  if (subjects.length === 0) {
    // No subject line: "Here's a clearer version:", and then "Hi John,".
    const greeting = all.findIndex((block) => linesOf(block).length === 1 && isSalutation(linesOf(block)[0]));
    const email = greeting === -1 ? [] : withoutRemarks(all.slice(greeting));
    const oneEmail = signOffAt(email) !== -1 && !email.some((block) => block.kind === "hr");
    const before = all.slice(0, Math.max(greeting, 0));
    const introduced = before.every((block) => block.kind === "hr" || (block.kind === "p" && /[:：]\W*$/.test(block.text)));
    if (oneEmail && introduced && isIntroduction(before)) return { subject: "", blocks: email };
  }
  return whole;
}

/** Items with an empty line between them are read one list each; in an email they are one list. */
function joinLists(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    const last = out[out.length - 1];
    const goesOn =
      (block.kind === "ul" && last?.kind === "ul") ||
      (block.kind === "ol" && last?.kind === "ol" && block.start === last.start + last.items.length);
    if (goesOn && (last.kind === "ul" || last.kind === "ol") && (block.kind === "ul" || block.kind === "ol")) {
      out[out.length - 1] = { ...last, items: [...last.items, ...block.items] };
    } else out.push(block);
  }
  return out;
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const tidy = (text: string) => text.split("\n").map((line) => line.trim()).join("\n");

function inlineHtml(text: string): string {
  return spans(text)
    .map((span) => {
      if (span.kind === "strong" || span.kind === "em") return `<${span.kind}>${inlineHtml(span.text)}</${span.kind}>`;
      if (span.kind === "code") return `<code>${escape(span.text)}</code>`;
      if (span.kind === "link" && span.href) return `<a href="${escape(span.href)}">${escape(span.text)}</a>`;
      return escape(span.text).replace(/\n/g, "<br>");
    })
    .join("");
}

function inlineText(text: string): string {
  return spans(text)
    .map((span) => {
      if (span.kind === "strong" || span.kind === "em") return inlineText(span.text);
      if (span.kind === "link" && span.href && span.href !== span.text) return `${span.text} (${span.href.replace(/^mailto:/i, "")})`;
      return span.text;
    })
    .join("");
}

function blockHtml(block: Block): string {
  switch (block.kind) {
    case "h":
      return block.level <= 2 ? `<h2>${inlineHtml(block.text)}</h2>` : `<h3>${inlineHtml(block.text)}</h3>`;
    case "ul":
    case "ol": {
      const items = block.items.map((item) => `<li><p>${inlineHtml(item)}</p></li>`).join("");
      return block.kind === "ul" ? `<ul>${items}</ul>` : `<ol${block.start === 1 ? "" : ` start="${block.start}"`}>${items}</ol>`;
    }
    case "quote":
      return `<blockquote><p>${inlineHtml(tidy(block.text))}</p></blockquote>`;
    case "code":
      return `<pre><code>${escape(block.text)}</code></pre>`;
    case "hr":
      return "<hr>";
    default:
      return `<p>${inlineHtml(tidy(block.text))}</p>`;
  }
}

function blockText(block: Block): string {
  switch (block.kind) {
    case "ul":
      return block.items.map((item) => `- ${inlineText(item)}`).join("\n");
    case "ol":
      return block.items.map((item, i) => `${block.start + i}. ${inlineText(item)}`).join("\n");
    case "code":
      return block.text;
    case "hr":
      return "---";
    default:
      return inlineText(tidy(block.text));
  }
}

/**
 * One of Alet's answers as an email: its paragraphs, headings, lists, quotes,
 * code, links, bold and italic, in the HTML the composer's editor holds. Every
 * word is escaped, so an answer cannot bring in markup of its own.
 */
export function emailFromAnswer(answer: string): StartingEmail {
  const { subject, blocks } = emailIn(parse(answer));
  const email = joinLists(blocks);
  return { subject, html: email.map(blockHtml).join(""), text: email.map(blockText).join("\n\n") };
}

"use client";

import { Fragment, useState, type ReactNode } from "react";
import type { GuideSummary } from "./api";
import { FoundRating, type Shown } from "./answer";
import { notEnglish } from "./asked-about";
import { AskTeam, IncidentNote, Next, Title, type Turn, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { t } from "./text";

/**
 * Replies only the mail app gives, or gives in fewer words, and the lists
 * that every answer uses. An answer from the guides looks the same in the
 * mail app and on the website: that one is in answer.tsx.
 */
type Block =
  | { kind: "subject"; text: string }
  | { kind: "text"; lines: string[] }
  | { kind: "ordered"; start: number; items: string[] }
  | { kind: "bullets"; items: string[] };

/** The model writes plain text. This finds the lists and paragraphs in it. */
export function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let gap = true;
  for (const line of text.split("\n")) {
    const last = blocks[blocks.length - 1];
    if (!line.trim()) {
      gap = true;
      continue;
    }
    const numbered = /^\s*(\d{1,2})[.)]\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*•–]\s+(.+)$/.exec(line);
    const subject = /^\s*Subject:\s*(.+)$/i.exec(line);
    if (numbered) {
      // A blank line between two items does not end the list.
      if (last?.kind === "ordered" && Number(numbered[1]) === last.start + last.items.length) last.items.push(numbered[2]!);
      else blocks.push({ kind: "ordered", start: Number(numbered[1]), items: [numbered[2]!] });
    } else if (bullet) {
      if (last?.kind === "bullets") last.items.push(bullet[1]!);
      else blocks.push({ kind: "bullets", items: [bullet[1]!] });
    } else if (subject) blocks.push({ kind: "subject", text: subject[1]! });
    else if (!gap && last?.kind === "text") last.lines.push(line.trim());
    else if (!gap && last && last.kind !== "subject" && last.kind !== "text") last.items[last.items.length - 1] += ` ${line.trim()}`;
    else blocks.push({ kind: "text", lines: [line.trim()] });
    gap = false;
  }
  return blocks;
}

function Written({ text }: { text: string }) {
  return (
    <>
      {blocksOf(text).map((block, i) => {
        if (block.kind === "subject") {
          return (
            <p key={i} className={s.subject}>
              <strong>Subject:</strong> {block.text}
            </p>
          );
        }
        if (block.kind === "text") {
          return (
            <p key={i}>
              {block.lines.map((line, n) => (
                <Fragment key={n}>
                  {n > 0 && <br />}
                  {line}
                </Fragment>
              ))}
            </p>
          );
        }
        const items = block.items.map((item, n) => <li key={n}>{item}</li>);
        return block.kind === "ordered" ? (
          <ol key={i} className={s.list} start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={i} className={s.list}>
            {items}
          </ul>
        );
      })}
    </>
  );
}

export function CopyButton({ text, ctx }: { text: string; ctx: ViewContext }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    const done = await navigator.clipboard.writeText(text).then(() => true, () => false);
    setCopied(done);
    ctx.announce(done ? t.answer.copied : t.answer.copyFailed);
  };
  return (
    <div>
      <button type="button" className={s.button} onClick={() => void copy()}>
        {copied ? t.answer.copied : t.answer.copy}
      </button>
      {copied === false && <p>{t.answer.copyFailed}</p>}
    </div>
  );
}

type Line = { text: string; general?: boolean; step: string | null; /** Which source it came from, where there are several. */ cite?: number };

/** One sentence, with the number of its source where there are several. */
const said = ({ text, cite }: Line, i: number) => (
  <Fragment key={i}>
    {i > 0 && " "}
    {text}
    {cite !== undefined && (
      <>
        {" "}
        <span className={s.cite} data-unread>
          [<span className={s.sr}>{t.answer.sourceNumber(cite)}</span>
          <span aria-hidden>{cite}</span>]
        </span>
      </>
    )}
  </Fragment>
);

/** Steps that follow each other become one numbered list. */
export function Lines({ lines }: { lines: Line[] }) {
  const parts: ReactNode[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    // General statements stand apart from what Zoiko Mail does.
    const label = line.general ? !lines[i - 1]?.general && <strong data-general>{t.answer.general}</strong> : lines[i - 1]?.general && <strong>{t.guide.product}: </strong>;
    const steps: Line[][] = [];
    for (; i < lines.length && lines[i]!.step; i += 1) {
      const last = steps[steps.length - 1];
      // Two sentences of one step stay together.
      if (last && last[0]!.step === lines[i]!.step) last.push(lines[i]!);
      else steps.push([lines[i]!]);
    }
    if (steps.length > 1) {
      parts.push(
        <ol key={i} className={s.steps}>
          {steps.map((step, n) => (
            <li key={n}>{step.map(said)}</li>
          ))}
        </ol>
      );
      continue;
    }
    // Statements that belong together read as short paragraphs, as in the design.
    let end = i;
    while (end < lines.length && !lines[end]!.step && !lines[end]!.general) end += 1;
    if (steps.length === 0 && !label && end - i > 1) {
      parts.push(
        <Fragment key={i}>
          <p>{lines.slice(i, i + 2).map(said)}</p>
          {end - i > 2 && <p>{lines.slice(i + 2, end).map(said)}</p>}
        </Fragment>
      );
      i = end;
      continue;
    }
    parts.push(
      <p key={`p${i}`}>
        {label}
        {steps[0] ? steps[0].map(said) : said(line, 0)}
      </p>
    );
    if (steps.length === 0) i += 1;
  }
  return <>{parts}</>;
}

/** An AI answer's sentences. One source needs no number after every sentence. */
export const linesOf = (answer: Extract<Shown, { type: "ANSWER" }>, numbered: boolean): Line[] =>
  answer.sentences.map((x) => ({ text: x.text, general: x.general, step: x.step ? `${x.source}:${x.step}` : null, ...(numbered && answer.sources.length > 1 ? { cite: x.source } : {}) }));

/** A guide's own words, when the AI could not write the answer. */
export const linesFound = ({ lines, steps }: Extract<Shown, { type: "FOUND" }>["reply"]): Line[] => [
  ...lines.map((line) => ({ ...line, step: null })),
  ...steps.map((text, i) => ({ text, step: String(i) })),
];

function Guides({ guides, ctx, label }: { guides: GuideSummary[]; ctx: ViewContext; label: string }) {
  if (guides.length === 0) return null;
  return (
    <div>
      <p className={s.muted}>{label}</p>
      {guides.map((g) => (
        <Next key={g.key} onClick={() => ctx.go({ name: "guide", key: g.key })}>
          {g.title}
        </Next>
      ))}
    </div>
  );
}

/** Alet AI is only mentioned while the guide that says what it does is published. */
export const writingText = (guides: GuideSummary[]) => t.answer.cannotWrite(guides.some((g) => g.key === "what-alet-ai-does"));

/** Said first, so that nobody thinks the steps are the email they asked for. */
export function WritingNote({ guides }: { guides: GuideSummary[] }) {
  return (
    <>
      <p>{writingText(guides)}</p>
      <p>{t.answer.writingHow}</p>
    </>
  );
}

export type AppShown = Exclude<Shown, { type: "TALK" | "ROUTE" | "ANSWER" }>;

export function AppAnswer({ ctx, answer, turn, name }: { ctx: ViewContext; answer: AppShown; turn: Turn; name: string }) {
  const { question, guide, earlier } = turn;
  const again = <Next onClick={() => ctx.ask(question, guide, earlier)}>{t.answer.again}</Next>;

  if (answer.type === "HELP") {
    return (
      <div className={s.stack} data-answer="HELP">
        <div className={`${s.said} ${s.stack}`}>
          <Title>{t.answer.helpTitle(name)}</Title>
          <Written text={answer.text} />
          <p className={s.source} data-unread>
            {t.answer.helpNoteApp}
          </p>
        </div>
        <div className={s.after}>
          <CopyButton text={answer.text} ctx={ctx} />
          {again}
        </div>
      </div>
    );
  }

  if (answer.type === "FOUND") {
    const { title } = answer.reply;
    return (
      <div className={s.stack} data-answer="FOUND">
        {answer.incident && <IncidentNote ctx={ctx} />}
        <div className={`${s.said} ${s.stack}`}>
          <Title>{t.answer.title(name)}</Title>
          {answer.writing ? <WritingNote guides={answer.guides} /> : <p>{t.answer.foundApp(title)}</p>}
          <Lines lines={linesFound(answer.reply)} />
        </div>
        {answer.writing && window.location.pathname.startsWith("/mail") && (
          <div className={s.row}>
            <a className={`${s.button} ${s.primary}`} href="/mail/alet">
              {t.answer.openAlet}
            </a>
          </div>
        )}
        <Guides guides={answer.guides.slice(0, answer.writing ? 2 : 1)} ctx={ctx} label={t.answer.more} />
        <FoundRating ctx={ctx} answer={answer} />
      </div>
    );
  }

  const unsure = answer.type === "UNVERIFIED";
  return (
    <div className={s.stack} data-answer={answer.type}>
      <div className={`${s.said} ${s.stack}`}>
        <Title>{t.answer.title(name)}</Title>
        <p>{unsure ? t.answer.unverifiedApp : t.answer.clarify(answer.guides.map((g) => g.title))}</p>
        {answer.guides.length === 0 && <p>{t.answer.which}</p>}
        {notEnglish(question) && <p data-language>{t.answer.english}</p>}
      </div>
      {answer.incident && <IncidentNote ctx={ctx} />}
      <Guides guides={answer.guides.slice(0, unsure ? 2 : 3)} ctx={ctx} label={t.answer.relatedApp} />
      <AskTeam ctx={ctx} message={question} label={ctx.config.forms.some((f) => f.kind === "SUPPORT") ? t.answer.team : undefined} />
    </div>
  );
}

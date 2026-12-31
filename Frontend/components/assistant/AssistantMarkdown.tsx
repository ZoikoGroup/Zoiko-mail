"use client";

import { Fragment, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { parse, spans } from "@/lib/answer-markdown";

/**
 * The assistant answers in Markdown. This renders the part of it answers use
 * (paragraphs, headings, lists, quotes, code, bold, italic, inline code and
 * links) as React elements. Nothing is ever set as HTML, so an answer cannot
 * inject markup or script; links open only for http(s) and mailto.
 */

/** Bold, italic, inline code and links within one block of text. */
function inline(text: string, keyPrefix: string): ReactNode[] {
  return spans(text).flatMap((span, n) => {
    const key = `${keyPrefix}-${n}`;
    switch (span.kind) {
      case "code":
        return (
          <code key={key} className="rounded bg-[var(--s2)] px-1 py-0.5 font-mono text-[0.9em] text-[var(--ink)]">
            {span.text}
          </code>
        );
      case "strong":
        return <strong key={key} className="font-semibold text-[var(--ink)]">{inline(span.text, key)}</strong>;
      case "em":
        return <em key={key}>{inline(span.text, key)}</em>;
      case "link":
        return span.href ? (
          <a key={key} href={span.href} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline underline-offset-2">
            {span.text}
          </a>
        ) : (
          <span key={key}>{span.text}</span>
        );
      default:
        return withBreaks(span.text, key);
    }
  });
}

function withBreaks(text: string, key: string): ReactNode[] {
  return text.split("\n").map((part, i) => (
    <Fragment key={`${key}-${i}`}>
      {i > 0 && <br />}
      {part}
    </Fragment>
  ));
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--s2)]">
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1 text-[11px] text-[var(--ink3)]">
        <span>{lang || "text"}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              // Clipboard refused; the code can still be selected.
            }
          }}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--surface)] hover:text-[var(--ink)]"
        >
          {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
          {copied ? "Copied" : "Copy code"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[12.5px] leading-relaxed text-[var(--ink)]">
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function AssistantMarkdown({ text }: { text: string }) {
  const blocks = parse(text);
  return (
    <div className="space-y-3 text-[14px] leading-relaxed text-[var(--ink)] [overflow-wrap:anywhere]">
      {blocks.map((block, i) => {
        const key = `b${i}`;
        switch (block.kind) {
          case "h": {
            const size = block.level <= 2 ? "text-[16px]" : "text-[14.5px]";
            return <p key={key} className={`${size} font-semibold text-[var(--ink)]`}>{inline(block.text, key)}</p>;
          }
          case "ul":
            return (
              <ul key={key} className="list-disc space-y-1 pl-5">
                {block.items.map((item, j) => <li key={j}>{inline(item, `${key}-${j}`)}</li>)}
              </ul>
            );
          case "ol":
            return (
              <ol key={key} start={block.start} className="list-decimal space-y-1 pl-5">
                {block.items.map((item, j) => <li key={j}>{inline(item, `${key}-${j}`)}</li>)}
              </ol>
            );
          case "quote":
            return (
              <blockquote key={key} className="border-l-2 border-[var(--border)] pl-3 text-[var(--ink2)]">
                {inline(block.text, key)}
              </blockquote>
            );
          case "code":
            return <CodeBlock key={key} lang={block.lang} text={block.text} />;
          case "hr":
            return <hr key={key} className="border-[var(--border)]" />;
          default:
            return <p key={key}>{inline(block.text, key)}</p>;
        }
      })}
    </div>
  );
}

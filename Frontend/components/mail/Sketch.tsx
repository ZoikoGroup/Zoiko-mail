"use client";

import { useEffect, useRef, useState } from "react";
import type { Fragment } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { Check, RefreshCw, WandSparkles } from "lucide-react";
import type { SketchedEmail } from "@/lib/assistant-api";
import { useSketchEmail } from "@/lib/assistant-hooks";
import { contentOf, ownWriting, textOf } from "@/lib/own-writing";
import { CopyButton, EmailText, Outline, Problem, ToolButton, UndoButton, Working, WritingPopup, canRetry, useApply } from "@/components/mail/WritingPopup";

/** The most the server takes (assistant.schema.ts). */
const MAX_PROMPT = 2_000;

const EXAMPLES = [
  "Write a professional email requesting two days of leave",
  "Follow up on a proposal I sent last week",
  "Thank a client for today's meeting and confirm the next steps",
];

/** An instruction rather than an email: "Write a mail to…", "please draft an email…". */
const INSTRUCTION = /^(please\s+|kindly\s+|(can|could|would) you\s+(please\s+)?|help me\s+(to\s+)?)?(write|draft|compose|create|generate|prepare|make)\b[^.!?]*\b(e-?mail|mail|message|letter|reply|request|application|note)\b/i;

/** The subject of a reply or forward, which keeps the conversation together. */
const REPLY_SUBJECT = /^\s*(re|fwd?)\s*:/i;

/**
 * Sketch, in the composer: the person describes the email they need, and Alet
 * writes it, subject and all. The email in the composer changes only when they
 * press Apply Changes.
 */
export function Sketch({
  editor,
  host,
  mailboxId,
  disabled = false,
  subject,
  onSubject,
}: {
  editor: Editor;
  /** The composer's window: the popup covers it, and moves and sizes with it. */
  host: HTMLElement | null;
  /** The shared inbox the email goes out as, whose AI switch then applies. */
  mailboxId?: string;
  disabled?: boolean;
  subject: string;
  onSubject: (subject: string) => void;
}) {
  const ask = useSketchEmail();
  const { applied, apply, undo } = useApply(editor);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const subjectBefore = useRef("");
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [email, setEmail] = useState<(SketchedEmail & { content: Fragment; prompt: string }) | null>(null);

  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);

  const start = () => {
    // The request typed in the email itself, rather than here: take it from there.
    const typed = textOf(ownWriting(editor.state.doc).content).trim();
    if (!prompt.trim() && typed.length <= MAX_PROMPT && INSTRUCTION.test(typed)) setPrompt(typed);
    setOpen(true);
  };

  const wanted = prompt.trim();
  // Another version is of the same description. A changed one starts afresh.
  const same = email !== null && email.prompt === wanted;
  const working = ask.isPending;

  const generate = () => {
    if (working || wanted.length < 3) return;
    ask.mutate(
      { prompt: wanted, previous: same ? { subject: email.subject, html: email.html } : undefined, mailboxId },
      { onSuccess: (result) => setEmail({ ...result, content: contentOf(result.html, editor.schema), prompt: wanted }) }
    );
  };

  const close = () => {
    // Also lets go of an answer still on its way. The description, and an
    // email already written, are still here when Sketch is opened again.
    ask.reset();
    setOpen(false);
    button.current?.focus();
  };

  const own = open ? ownWriting(editor.state.doc) : null;
  const keepsSubject = REPLY_SUBJECT.test(subject);
  const blanks = email ? Array.from(new Set(`${email.subject} ${textOf(email.content)}`.match(/\[[^\][\n]{2,60}\]/g) ?? [])) : [];

  const applyEmail = () => {
    if (!email) return;
    const { from, to } = ownWriting(editor.state.doc);
    subjectBefore.current = subject;
    setOpen(false);
    apply(from, to, email.content);
    if (!keepsSubject) onSubject(email.subject);
    setEmail(null);
    setPrompt("");
  };

  return (
    <>
      {applied && (
        <UndoButton
          onClick={() => {
            undo();
            onSubject(subjectBefore.current);
          }}
        />
      )}
      <ToolButton
        icon={WandSparkles}
        label="Sketch"
        title="Describe an email and let Alet AI write it"
        open={open}
        disabled={disabled || !host}
        buttonRef={button}
        onClick={start}
      />
      {open && host && (
        <WritingPopup
          host={host}
          icon={WandSparkles}
          title="Sketch"
          subtitle="Describe an email, and Alet AI writes it"
          working={working}
          onClose={close}
          footer={
            <>
              {email && !working && (
                <div className="mb-2.5 space-y-1 text-[11.5px] leading-snug text-[var(--ink3)]">
                  {blanks.length > 0 && (
                    <p className="font-semibold text-[var(--warn)]">Fill in before you send: {blanks.join(", ")}</p>
                  )}
                  <p>
                    Alet can make mistakes, so read the email before you send it.
                    {own && own.content.size > 0 && " Applying it replaces what you have written; Undo brings that back."}
                  </p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {email && (
                  <button type="button" onClick={applyEmail} disabled={working} className="zoiko-btn pri w-full sm:w-auto">
                    <Check className="h-4 w-4" aria-hidden /> Apply Changes
                  </button>
                )}
                <button
                  type="button"
                  onClick={generate}
                  disabled={working || wanted.length < 3 || (ask.error !== null && !canRetry(ask.error))}
                  className={`zoiko-btn flex-1 sm:flex-none ${email ? "" : "pri"}`}
                >
                  {same ? <RefreshCw className="h-3.5 w-3.5" aria-hidden /> : <WandSparkles className="h-3.5 w-3.5" aria-hidden />}
                  {same ? "Regenerate" : "Generate"}
                </button>
                {email && <CopyButton content={email.content} schema={editor.schema} subject={email.subject} disabled={working} />}
                <button type="button" onClick={close} className="zoiko-btn ml-auto flex-1 sm:flex-none">
                  Cancel
                </button>
              </div>
            </>
          }
        >
          <label className="mb-1.5 block text-[12.5px] font-semibold text-[var(--ink2)]" htmlFor="sketch-prompt">
            What should the email say?
          </label>
          <textarea
            ref={box}
            id="sketch-prompt"
            value={prompt}
            maxLength={MAX_PROMPT}
            rows={email || working ? 2 : 3}
            placeholder="For example: Write a professional email requesting two days of leave"
            onChange={(e) => {
              setPrompt(e.target.value);
              if (ask.error) ask.reset();
            }}
            onKeyDown={(e) => {
              // Enter generates, as it sends in the Alet chat; Shift+Enter starts a new line.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              generate();
            }}
            className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] outline-none placeholder:text-[var(--ink3)] focus:border-[var(--accent)]"
          />
          {!email && !working && !ask.error && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => {
                    setPrompt(example);
                    box.current?.focus();
                  }}
                  className="rounded-full border border-[var(--border)] bg-[var(--s2)] px-3 py-1 text-left text-[11.5px] text-[var(--ink2)] transition hover:border-[var(--accent)] hover:text-[var(--ink)]"
                >
                  {example}
                </button>
              ))}
            </div>
          )}
          <div className={email || working || ask.error ? "mt-4" : ""}>
            {working && <Working>{same ? "Alet is writing another version…" : "Alet is writing your email…"}</Working>}
            {ask.error && (
              <Problem error={ask.error} after={email ? "The email below is still here to use." : "Your email has not been changed."} />
            )}
            {email ? (
              <div className={`rounded-xl border border-[var(--border)] px-4 py-3 ${working ? "opacity-60" : ""}`}>
                <p className="mb-3 border-b border-[var(--border)] pb-2.5 text-sm text-[var(--ink)]" data-testid="sketch-subject">
                  <span className="text-[var(--ink3)]">Subject: </span>
                  <span className={keepsSubject ? "" : "font-semibold"}>{keepsSubject ? subject : email.subject}</span>
                </p>
                <EmailText key={email.html} content={email.content} schema={editor.schema} dimmed={working} />
              </div>
            ) : (
              working && <Outline paragraphs={[1, 3, 2, 1]} />
            )}
            <p role="status" className="sr-only">
              {email && !working ? "The email is ready." : ""}
            </p>
          </div>
        </WritingPopup>
      )}
    </>
  );
}

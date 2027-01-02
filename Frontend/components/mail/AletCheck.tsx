"use client";

import { useMemo, useRef, useState } from "react";
import type { Fragment } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { Check, CheckCircle2, PenLine, RefreshCw, Sparkles } from "lucide-react";
import { useCheckDraft } from "@/lib/assistant-hooks";
import { contentOf, htmlOf, ownWriting, textOf, type OwnWriting } from "@/lib/own-writing";
import { countChanges, diffWords } from "@/lib/word-diff";
import {
  CopyButton,
  EmailText,
  Outline,
  Problem,
  ToolButton,
  UndoButton,
  ViewSwitch,
  Working,
  WritingPopup,
  canRetry,
  useApply,
} from "@/components/mail/WritingPopup";

const VIEWS = ["Changes", "Corrected", "Original"] as const;

/**
 * Alet in the composer: checks the grammar, spelling, punctuation and sentence
 * structure of everything the person has written. It shows each correction,
 * and changes the email only when they press Apply Changes; or it says that
 * there is nothing to correct.
 */
export function AletCheck({
  editor,
  host,
  mailboxId,
  disabled = false,
}: {
  editor: Editor;
  /** The composer's window: the popup covers it, and moves and sizes with it. */
  host: HTMLElement | null;
  /** The shared inbox the email goes out as, whose AI switch then applies. */
  mailboxId?: string;
  disabled?: boolean;
}) {
  const ask = useCheckDraft();
  const { applied, apply, undo } = useApply(editor);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState<OwnWriting | null>(null);
  const [corrected, setCorrected] = useState<{ html: string; content: Fragment } | null>(null);
  const [view, setView] = useState<(typeof VIEWS)[number]>("Changes");

  const written = own !== null && own.content.size > 0;
  const changes = useMemo(
    () => (own && corrected ? diffWords(textOf(own.content), textOf(corrected.content)) : []),
    [own, corrected]
  );

  /** Check the email as it is now; `previous` is the version on screen, to get another one. */
  const check = (previous?: string) => {
    const writing = ownWriting(editor.state.doc);
    setOwn(writing);
    ask.reset();
    if (writing.content.size === 0) return;
    ask.mutate(
      { draft: htmlOf(writing.content, editor.schema), previous, mailboxId },
      {
        onSuccess: (result) => {
          setView("Changes");
          setCorrected(result.clean ? null : { html: result.html, content: contentOf(result.html, editor.schema) });
        },
      }
    );
  };

  const close = () => {
    // Also lets go of an answer still on its way.
    ask.reset();
    setOpen(false);
    button.current?.focus();
  };

  const applyCorrections = () => {
    if (!own || !corrected) return;
    if (!editor.state.doc.eq(own.doc)) {
      // Something else changed the email meanwhile. These corrections are of a text that is gone.
      setCorrected(null);
      check();
      return;
    }
    setOpen(false);
    apply(own.from, own.to, corrected.content);
  };

  const working = ask.isPending;
  const clean = !working && ask.data?.clean === true;
  const ready = corrected !== null && !working;
  const count = countChanges(changes);
  const kept = [own?.signature && "your signature", own?.quote && "the quoted message"].filter(Boolean).join(" and ");

  return (
    <>
      {applied && <UndoButton onClick={undo} />}
      <ToolButton
        icon={Sparkles}
        label="Alet"
        title="Check the grammar and spelling of this email with Alet AI"
        open={open}
        disabled={disabled || !host}
        buttonRef={button}
        onClick={() => {
          setCorrected(null);
          setOpen(true);
          check();
        }}
      />
      {open && host && (
        <WritingPopup
          host={host}
          icon={Sparkles}
          title="Alet"
          subtitle="Grammar check"
          working={working}
          onClose={close}
          footer={
            <>
              {ready && (
                <p className="mb-2.5 text-[11.5px] leading-snug text-[var(--ink3)]">
                  Alet can make mistakes, so check the changes before you apply them.
                  {kept && ` ${kept[0].toUpperCase()}${kept.slice(1)} ${own?.signature && own.quote ? "stay as they are" : "stays as it is"}.`}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {(corrected || working) && (
                  <>
                    <button type="button" onClick={applyCorrections} disabled={!ready} className="zoiko-btn pri w-full sm:w-auto">
                      <Check className="h-4 w-4" aria-hidden /> Apply Changes
                    </button>
                    <button type="button" onClick={() => check(corrected?.html)} disabled={!ready} className="zoiko-btn flex-1 sm:flex-none">
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Regenerate
                    </button>
                    <CopyButton content={corrected?.content ?? null} schema={editor.schema} disabled={!ready} />
                  </>
                )}
                {ask.error && !corrected && canRetry(ask.error) && (
                  <button type="button" onClick={() => check()} className="zoiko-btn pri">
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Try Again
                  </button>
                )}
                <button type="button" onClick={close} className="zoiko-btn ml-auto flex-1 sm:flex-none">
                  {clean || !written ? "Close" : "Cancel"}
                </button>
              </div>
            </>
          }
        >
          {!written && (
            <Note icon={<PenLine className="h-5 w-5" aria-hidden />}>
              Write your message first, and Alet will check all of it. To have an email written for you, use Sketch.
            </Note>
          )}
          {working && <Working>{corrected ? "Alet is writing another version…" : "Alet is checking your email…"}</Working>}
          {ask.error && (
            <Problem error={ask.error} after={corrected ? "The version below is still here to use." : "Your email has not been changed."} />
          )}
          {clean && (
            <Note icon={<CheckCircle2 className="h-6 w-6" aria-hidden />} good>
              No grammatical errors found. You can proceed with sending your email.
            </Note>
          )}
          {working && !corrected && own && <Outline paragraphs={outlineOf(own.content)} />}
          {corrected && own && !clean && (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p role="status" className="text-[12.5px] font-semibold text-[var(--ink2)]">
                  {ready && (count === 1 ? "1 suggested change" : `${count} suggested changes`)}
                </p>
                <ViewSwitch views={VIEWS} view={view} onView={setView} />
              </div>
              {view === "Changes" ? (
                <p
                  data-testid="writing-changes"
                  className={`whitespace-pre-wrap text-sm leading-7 text-[var(--ink)] [overflow-wrap:anywhere] ${working ? "opacity-40" : ""}`}
                >
                  {changes.map((part, i) =>
                    part.type === "same" ? (
                      part.text
                    ) : part.type === "removed" ? (
                      <del key={i} className="rounded bg-[var(--crit-soft)] px-0.5 text-[var(--crit)]">
                        {part.text}
                      </del>
                    ) : (
                      <ins key={i} className="rounded bg-[var(--ok-soft)] px-0.5 font-medium text-[var(--ok)] no-underline">
                        {part.text}
                      </ins>
                    )
                  )}
                </p>
              ) : (
                <EmailText
                  key={view + corrected.html}
                  content={view === "Original" ? own.content : corrected.content}
                  schema={editor.schema}
                  dimmed={working}
                />
              )}
            </>
          )}
        </WritingPopup>
      )}
    </>
  );
}

function outlineOf(content: Fragment): number[] {
  const paragraphs: number[] = [];
  content.forEach((block) => {
    if (block.textContent.trim() && paragraphs.length < 5) paragraphs.push(Math.min(3, Math.ceil(block.textContent.length / 80)));
  });
  return paragraphs;
}

function Note({ icon, good = false, children }: { icon: React.ReactNode; good?: boolean; children: React.ReactNode }) {
  return (
    <div className="zoi-fade flex flex-col items-center gap-3 px-6 py-6 text-center" role="status">
      <span
        className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
          good ? "bg-[var(--ok-soft)] text-[var(--ok)]" : "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
        }`}
      >
        {icon}
      </span>
      <p className={`max-w-sm ${good ? "text-[14px] font-medium text-[var(--ink)]" : "text-[13px] text-[var(--ink2)]"}`}>{children}</p>
    </div>
  );
}

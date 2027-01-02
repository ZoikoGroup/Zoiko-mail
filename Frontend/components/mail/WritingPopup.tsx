"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { closeHistory } from "@tiptap/pm/history";
import { DOMSerializer, type Fragment, type Schema } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { AlertTriangle, Check, Copy, RefreshCw, Undo2, X, type LucideIcon } from "lucide-react";
import { ApiError } from "@/lib/api-client";
import { htmlOf, textOf } from "@/lib/own-writing";
import { EMAIL_TEXT } from "@/components/mail/RichTextEditor";

/** The parts Alet's check and Sketch share: button, popup, email text, copying, and changing the email. */

export function ToolButton({
  icon: Icon,
  label,
  title,
  open,
  disabled,
  onClick,
  buttonRef,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  open: boolean;
  disabled: boolean;
  onClick: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={title}
      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[color:color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] px-2.5 text-xs font-semibold text-[var(--accent-ink)] transition hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
    </button>
  );
}

/** Takes back what a tool put in the email. */
export function UndoButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Bring back the email you had before"
      className="zoi-fade inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[var(--ink2)] transition hover:bg-[var(--s2)] hover:text-[var(--ink)]"
    >
      <Undo2 className="h-3.5 w-3.5" aria-hidden /> Undo
    </button>
  );
}

/**
 * Puts new content in the email as one step for undo. `applied` stays true
 * until the email changes again: after that, undo would take back whatever
 * was typed since.
 */
export function useApply(editor: Editor) {
  const [applied, setApplied] = useState(false);
  useEffect(() => {
    if (!applied) return;
    const changed = () => setApplied(false);
    editor.on("update", changed);
    return () => {
      editor.off("update", changed);
    };
  }, [applied, editor]);

  const apply = (from: number, to: number, content: Fragment) => {
    editor
      .chain()
      .command(({ tr }) => {
        closeHistory(tr).replaceWith(from, to, content);
        tr.setSelection(Selection.near(tr.doc.resolve(from + content.size), -1));
        return true;
      })
      .focus()
      .run();
    setApplied(true);
  };
  const undo = () => editor.chain().focus().undo().run();
  return { applied, apply, undo };
}

/** The popup, over the composer's window and part of it: it opens no page, and the composer stays as it was. */
export function WritingPopup({
  host,
  icon: Icon,
  title,
  subtitle,
  working,
  onClose,
  children,
  footer,
}: {
  host: HTMLElement;
  icon: LucideIcon;
  title: string;
  subtitle: string;
  working: boolean;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);

  // The popup itself, unless a field in it already took the focus. Never a
  // button: a key pressed out of habit must not apply anything.
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  /** Tab goes round inside the popup; the composer behind it is out of reach until it closes. */
  const keepFocus = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "Tab" || !panel.current) return;
    const stops = Array.from(
      panel.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]')
    );
    const first = stops[0];
    const last = stops[stops.length - 1];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === panel.current : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  };

  return createPortal(
    <>
      {/* The rest of the screen: a click there closes the popup, not the composer under it. */}
      <div className="fixed inset-0 z-10" onClick={onClose} />
      <div className="absolute inset-0 z-20 flex flex-col justify-end overflow-hidden rounded-t-2xl p-2 sm:rounded-2xl sm:p-4">
        <div
          className="zoi-modal-mask absolute inset-0 bg-[color:color-mix(in_srgb,var(--surface)_70%,transparent)] backdrop-blur-[2px]"
          onClick={onClose}
        />
        <section
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          onKeyDown={keepFocus}
          className="zoi-modal-panel relative flex max-h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--sh3)] !outline-none"
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-4 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[var(--zm-compose-from)] to-[var(--zm-compose-to)] text-white shadow-[0_6px_16px_-6px_rgba(47,111,237,0.7)]">
              <Icon className={`h-[18px] w-[18px] ${working ? "animate-pulse" : ""}`} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h3 id={titleId} className="text-[15px] font-semibold leading-tight text-[var(--ink)]">
                {title}
              </h3>
              <p className="truncate text-[11.5px] text-[var(--ink3)]">{subtitle}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${title}`}
              className="shrink-0 rounded-md p-1.5 text-[var(--ink3)] transition hover:bg-[var(--s2)] hover:text-[var(--ink2)]"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          <footer className="shrink-0 border-t border-[var(--border)] px-4 py-3">{footer}</footer>
        </section>
      </div>
    </>,
    host
  );
}

/** Email text as the editor shows it, built through the editor's own schema. */
export function EmailText({ content, schema, dimmed = false }: { content: Fragment; schema: Schema; dimmed?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.replaceChildren(DOMSerializer.fromSchema(schema).serializeFragment(content));
  }, [content, schema]);
  return (
    <div className="zoi-fade">
      <div
        ref={box}
        data-testid="writing-text"
        className={`${EMAIL_TEXT} transition-opacity duration-200 [overflow-wrap:anywhere] ${dimmed ? "opacity-40" : ""}`}
      />
    </div>
  );
}

export function Working({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="mb-3 flex items-center gap-2 text-[12.5px] font-medium text-[var(--accent-ink)]">
      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
      {children}
    </p>
  );
}

/** The wait, in the shape of an email: a few lines for each paragraph. */
export function Outline({ paragraphs }: { paragraphs: number[] }) {
  return (
    <div className="space-y-4" aria-hidden data-testid="writing-loading">
      {paragraphs.map((lines, i) => (
        <div key={i} className="space-y-2">
          {Array.from({ length: lines }, (_, line) => (
            <div key={line} className={`zoi-skeleton h-3 rounded-full ${line === lines - 1 ? ["w-2/5", "w-3/5", "w-1/2"][i % 3] : "w-full"}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Problem({ error, after }: { error: Error; after: string }) {
  return (
    <div
      role="alert"
      className="zoi-fade mb-3 flex items-start gap-2 rounded-xl border border-[color:color-mix(in_srgb,var(--crit)_40%,transparent)] bg-[var(--crit-soft)] px-3.5 py-3 text-[13px] text-[var(--crit)]"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {error instanceof ApiError ? error.readableMessage : "Something went wrong. Try again."} {after}
      </span>
    </div>
  );
}

/** Whether asking again could end differently: not for a refusal, or a service nobody has set up. */
export function canRetry(error: Error): boolean {
  if (!(error instanceof ApiError)) return true;
  return (error.status === 0 || error.status === 429 || error.status >= 500) && error.code !== "ASSISTANT_NOT_CONFIGURED";
}

/** Copies an email with its formatting where the browser can carry it, and as text for everywhere else. */
export function CopyButton({ content, schema, subject, disabled }: { content: Fragment | null; schema: Schema; subject?: string; disabled: boolean }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => setState("idle"), [content]);
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = useCallback(async () => {
    if (!content) return;
    const text = `${subject ? `Subject: ${subject}\n\n` : ""}${textOf(content)}`;
    try {
      if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(text);
      else {
        const line = document.createElement("p");
        line.textContent = `Subject: ${subject}`;
        const html = `${subject ? line.outerHTML : ""}${htmlOf(content, schema)}`;
        const part = (type: string, value: string) => new Blob([value], { type });
        await navigator.clipboard.write([new ClipboardItem({ "text/html": part("text/html", html), "text/plain": part("text/plain", text) })]);
      }
      setState("done");
    } catch {
      setState("failed");
    }
  }, [content, schema, subject]);

  return (
    <button type="button" onClick={() => void copy()} disabled={disabled || !content} className="zoiko-btn flex-1 sm:flex-none">
      {state === "done" ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      <span aria-live="polite">{state === "done" ? "Copied" : state === "failed" ? "Couldn’t copy" : "Copy"}</span>
    </button>
  );
}

/** Which of several views of an email is shown. */
export function ViewSwitch<T extends string>({ views, view, onView }: { views: readonly T[]; view: T; onView: (view: T) => void }) {
  return (
    <div role="group" aria-label="Version shown" className="flex shrink-0 rounded-lg border border-[var(--border)] bg-[var(--s2)] p-0.5">
      {views.map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={view === name}
          onClick={() => onView(name)}
          className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
            view === name ? "bg-[var(--surface)] text-[var(--ink)] shadow-[var(--sh1)]" : "text-[var(--ink3)] hover:text-[var(--ink)]"
          }`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

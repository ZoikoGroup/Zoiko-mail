"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Settings as SettingsIcon, X } from "lucide-react";
import { aletApi, type AletConfig } from "./api";
import { looksLikeSecret } from "./secret-screen";
import { CurrentView, type Preferences, type View, type ViewContext } from "./views";
import s from "./public-alet.module.css";

const PLAIN: Preferences = { reduceMotion: false, roomy: false, quiet: false };
const MAX_QUERY = 200;

interface Entry {
  id: number;
  view: View;
  scroll: number;
}

export interface FrameBridge {
  /** Whether the page around the frame is phone sized; the frame cannot tell. */
  sheet: boolean;
  onState: (state: { open: boolean; available: boolean }) => void;
}

/**
 * The public chatbot (wireframes 01, 05, 06, 07, 09, 10 and 14), without AI:
 * it finds and shows published guides.
 *
 * Everything about the conversation is held in memory and gone on reload.
 * With a `frame` it is running inside another website through
 * public/alet-widget.js.
 */
export default function PublicAlet({ frame, inlineOnPhones }: { frame?: FrameBridge; inlineOnPhones?: boolean }) {
  const framed = Boolean(frame);
  const [config, setConfig] = useState<AletConfig | null>(null);
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [stack, setStack] = useState<Entry[]>([{ id: 0, view: { name: "welcome" }, scroll: 0 }]);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [prefs, setPrefs] = useState<Preferences>(PLAIN);
  // Bumped by "End and clear": everything below remounts, so a reply still on
  // its way belongs to a chat that no longer exists.
  const [generation, setGeneration] = useState(0);

  const saved = useRef(new Map<string, unknown>());
  const nextId = useRef(1);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);
  const onState = useRef(frame?.onState);
  onState.current = frame?.onState;

  const sheet = frame ? frame.sheet : narrow;
  const current = stack[stack.length - 1]!;

  useEffect(() => {
    const controller = new AbortController();
    aletApi
      .config(controller.signal)
      .then((c) => {
        if (controller.signal.aborted) return;
        setConfig(c);
        onState.current?.({ open: false, available: c.enabled });
      })
      .catch(() => {
        // The page works without the chat, so a chat that cannot start is
        // simply not shown. The website's loader offers a contact link.
        if (!controller.signal.aborted) onState.current?.({ open: false, available: false });
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (framed) return;
    const query = window.matchMedia("(max-width: 600px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [framed]);

  // Full screen means the page behind is really out of reach, for a screen
  // reader and the keyboard as well as the eye. The website's loader does the
  // same around the frame.
  useEffect(() => {
    if (!open || !sheet || framed) return;
    const others = Array.from(document.body.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !el.contains(root.current) && !el.inert
    );
    const overflow = document.body.style.overflow;
    for (const el of others) el.inert = true;
    document.body.style.overflow = "hidden";
    return () => {
      for (const el of others) el.inert = false;
      document.body.style.overflow = overflow;
    };
  }, [open, sheet, framed]);

  const announce = useCallback((message: string) => setStatus(message), []);

  const go = useCallback((view: View) => {
    const top = scroller.current?.scrollTop ?? 0;
    const id = nextId.current++;
    setProblem("");
    setStack((entries) => {
      const last = entries[entries.length - 1]!;
      return [...entries.slice(0, -1), { ...last, scroll: top }, { id, view, scroll: 0 }];
    });
  }, []);

  const back = useCallback(() => {
    setProblem("");
    setStack((entries) => (entries.length > 1 ? entries.slice(0, -1) : entries));
  }, []);

  const clear = useCallback(() => {
    saved.current = new Map();
    setStack([{ id: nextId.current++, view: { name: "welcome" }, scroll: 0 }]);
    setDraft("");
    setProblem("");
    setPrefs(PLAIN);
    setGeneration((n) => n + 1);
    setStatus("This chat was cleared");
  }, []);

  const close = useCallback(() => setOpen(false), []);

  // Focus: into the panel on opening, to the heading of each new screen, and
  // back to the launcher on closing. A screen that is still loading has no
  // heading yet, so the area that will hold it takes focus.
  useLayoutEffect(() => {
    // Not before the settings have loaded: the website would take "not
    // available" as final and remove the frame.
    if (config) onState.current?.({ open, available: config.enabled });
    if (open) {
      const area = scroller.current;
      if (area) {
        area.scrollTop = current.scroll;
        (area.querySelector<HTMLElement>("[data-view-title]") ?? area).focus({ preventScroll: true });
      }
    } else if (wasOpen.current) {
      launcher.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
    // Only when the screen changes: not while its scroll position is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current.id, generation]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    // Keep Tab inside only while this is a true full-screen dialog.
    if (event.key !== "Tab" || !sheet) return;
    const stops = Array.from(
      panel.current?.querySelectorAll<HTMLElement>("button, a[href], input, select, [tabindex='0']") ?? []
    ).filter((el) => el.offsetParent !== null);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) return;
    const at = document.activeElement;
    if (event.shiftKey && (at === first || !stops.includes(at as HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && at === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = draft.replace(/\s+/g, " ").trim();
    const refuse = (message: string) => {
      setProblem(message);
      input.current?.focus();
    };
    if (query.length < 2) return refuse("Type a word or question to search for.");
    if (looksLikeSecret(query)) return refuse("That looks like a password, code or key. It was not sent. Remove it and try again.");
    saved.current.delete(`results:${query}`);
    // The words stay in the box, so nothing is lost if the search fails.
    go({ name: "results", query });
  };

  const ctx: ViewContext | null = useMemo(
    () => config && { config, framed, go, back, announce, clear, prefs, setPrefs, saved: saved.current },
    // `generation` is here because clearing replaces `saved.current`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, framed, go, back, announce, clear, prefs, generation]
  );

  if (!config?.enabled || !ctx) return null;

  const classes = [s.root, sheet && s.sheet, framed && s.framed, inlineOnPhones && sheet && s.inline, prefs.roomy && s.roomy, prefs.reduceMotion && s.still];
  const privacyLink = (
    <button type="button" className={s.link} onClick={() => current.view.name !== "privacy" && go({ name: "privacy" })}>
      Privacy
    </button>
  );

  const content = (
    <div ref={root} className={classes.filter(Boolean).join(" ")} lang="en-US" dir="ltr" data-public-alet>
      {!open && (
        <button ref={launcher} type="button" className={s.launcher} onClick={() => setOpen(true)} aria-label="Open Alet assistant">
          {/* eslint-disable-next-line @next/next/no-img-element -- also served inside another site's frame */}
          <img src="/zoiko-icon.png" alt="" />
        </button>
      )}
      {open && (
        <aside
          ref={panel}
          className={s.panel}
          {...(sheet
            ? { role: "dialog", "aria-modal": true, "aria-labelledby": "alet-title" }
            : { "aria-label": `Ask ${config.name} public assistant` })}
          onKeyDown={onKeyDown}
        >
          <div className={s.header}>
            {stack.length > 1 && (
              <button type="button" className={s.icon} onClick={back} aria-label="Back">
                <ArrowLeft size={22} aria-hidden />
              </button>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
            {stack.length === 1 && <img src="/zoiko-icon.png" alt="" />}
            <div className={s.brand}>
              <h2 id="alet-title">Ask {config.name}</h2>
              <p>Zoiko Mail virtual assistant</p>
            </div>
            <button
              type="button"
              className={s.icon}
              onClick={() => current.view.name !== "settings" && go({ name: "settings" })}
              aria-label="Display and language"
            >
              <SettingsIcon size={20} aria-hidden />
            </button>
            <button type="button" className={s.icon} onClick={close} aria-label="Close assistant">
              <X size={22} aria-hidden />
            </button>
          </div>
          <p className={s.scope}>Public chat • No inbox access</p>

          <div ref={scroller} className={s.scroll} tabIndex={-1} role="group" aria-label="Assistant content">
            <CurrentView key={`${generation}:${current.id}`} view={current.view} ctx={ctx} />
          </div>

          <div className={s.composer}>
            <form onSubmit={submit} role="search" noValidate>
              <label htmlFor="alet-query" className={s.sr}>
                Search Zoiko Mail help
              </label>
              <input
                ref={input}
                id="alet-query"
                type="text"
                enterKeyHint="search"
                autoComplete="off"
                dir="auto"
                maxLength={MAX_QUERY}
                placeholder="Search Zoiko Mail help…"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (problem) setProblem("");
                }}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? "alet-problem alet-safety" : "alet-safety"}
              />
              <button type="submit" className={`${s.button} ${s.primary}`}>
                Search
              </button>
            </form>
            {problem && (
              <p id="alet-problem" className={s.problem} role="alert">
                {problem}
              </p>
            )}
            <div className={s.footer}>
              <p id="alet-safety">Do not share passwords or sensitive information.</p>
              {privacyLink}
            </div>
          </div>
        </aside>
      )}
      <div className={s.sr} {...(prefs.quiet ? {} : { role: "status", "aria-live": "polite", "aria-atomic": true })}>
        {open ? status : ""}
      </div>
    </div>
  );
  return framed ? content : createPortal(content, document.body);
}

"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Minus, X } from "lucide-react";
import { AletError, aletApi, newKey, type AletConfig } from "./api";
import { HelpLink } from "./ChatBoundary";
import { looksLikeSecret } from "./secret-screen";
import { Out, type Preferences, type Turn, type View, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { smallTalk } from "./small-talk";
import { t } from "./text";

// The screens are most of the chat, so they are only fetched when somebody is
// about to open it.
const loadViews = () => import("./views").then((m) => m.CurrentView);
const CurrentView = dynamic(loadViews, { ssr: false });
const soon = () => void loadViews().catch(() => undefined);

const PLAIN: Preferences = { large: false, reduceMotion: false, roomy: false, quiet: false };
const MAX_QUERY = 200;
const MAX_QUESTION = 2000;

interface Entry {
  id: number;
  view: View;
  scroll: number;
  /** What was in use when the visitor went on from here. */
  from?: string;
}

/** The boxes a visitor can leave a screen from, and come back to. */
const PLACES = ["id^='alet-turn-'", "data-claim", "data-notice", "data-plan", "data-support"];
/** Finds the same box again after the screen has been drawn anew. */
function placeOf(el: Element | null | undefined): string | undefined {
  const box = el?.closest(PLACES.map((p) => `[${p}]`).join(","));
  if (!box) return undefined;
  if (box.id) return `#${CSS.escape(box.id)}`;
  const name = PLACES.find((p) => box.hasAttribute(p))!;
  return `[${name}="${CSS.escape(box.getAttribute(name)!)}"]`;
}

/** Where a form keeps how far it got. The same names as in forms.tsx. */
const sendingId = (view: View) =>
  view.name === "request" ? `sending:${view.kind}` : view.name === "report" ? `reporting:${JSON.stringify(view.subject)}` : "";

/** The heading of the box the visitor left from, or of the screen. */
function landing(area: HTMLElement, from: string | undefined): HTMLElement | null {
  const box = from ? area.querySelector<HTMLElement>(from) : null;
  const heading = box?.querySelector<HTMLElement>("[data-view-title], h4, h5");
  if (heading && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  // Nothing yet when the box is still loading: the caller tries again.
  if (from && !box && area.querySelector("[data-view-title]") === null) return null;
  return heading ?? box ?? area.querySelector<HTMLElement>("[data-view-title]");
}

export interface FrameBridge {
  /** Whether the page around the frame is phone sized; the frame cannot tell. */
  sheet: boolean;
  onState: (state: { open: boolean; available: boolean }) => void;
}

/**
 * The public chatbot. It finds and shows published guides, and where they are
 * switched on it also answers questions with AI and takes requests.
 *
 * Everything about the conversation is held in memory and gone on reload.
 * With a `frame` it is running inside another website through
 * public/alet-widget.js.
 */
export default function PublicAlet({ frame, inlineOnPhones, inApp }: { frame?: FrameBridge; /** The button follows the page on a phone, instead of floating over it. */ inlineOnPhones?: boolean; /** Inside the mail app, which has its own pop-ups and phone buttons. */ inApp?: boolean }) {
  const framed = Boolean(frame);
  const [config, setConfig] = useState<AletConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [stack, setStack] = useState<Entry[]>([{ id: 0, view: { name: "welcome" }, scroll: 0 }]);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  /** The guide the next question is about, if the visitor chose one. */
  const [about, setAbout] = useState<Turn["guide"]>();
  /** An answer that arrived below or above what is on screen. */
  const [unseen, setUnseen] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [sent, setSent] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(PLAIN);
  // Bumped by "End and clear": everything below remounts, so a reply still on
  // its way belongs to a chat that no longer exists.
  const [generation, setGeneration] = useState(0);

  const saved = useRef(new Map<string, unknown>());
  // The guest session, in memory only: null on failure, because help must work
  // without one.
  const session = useRef<Promise<string | null> | null>(null);
  const nextId = useRef(1);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const waiting = useRef<Turn | null>(null);
  /** The button in the frame around the screens that focus goes back to. */
  const returnTo = useRef<HTMLElement | null>(null);
  const footerPrivacy = useRef<HTMLButtonElement>(null);
  const draftNow = useRef("");
  draftNow.current = draft;
  const wasOpen = useRef(false);
  const onState = useRef(frame?.onState);
  onState.current = frame?.onState;

  const sheet = frame ? frame.sheet : narrow;
  const current = stack[stack.length - 1]!;

  const read = useCallback((signal?: AbortSignal) => {
    aletApi
      .config(signal)
      .then((c) => {
        if (signal?.aborted) return;
        // Inside the mail app the reader is signed in already.
        setConfig(inApp ? { ...c, links: { ...c.links, signIn: null } } : c);
        if (!c.enabled) setOpen(false);
        onState.current?.({ open: c.enabled && wasOpen.current, available: c.enabled });
      })
      .catch(() => {
        // One that is already running keeps what it knew. One that cannot
        // start leaves a plain link; the website's loader has its own.
        if (signal?.aborted || known.current) return;
        setFailed(true);
        onState.current?.({ open: false, available: false });
      });
  }, [inApp]);
  const known = useRef(false);
  known.current = config !== null;
  const refresh = useCallback(() => read(), [read]);

  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal);
    return () => controller.abort();
  }, [read]);

  // What is switched on may have changed since the page was opened.
  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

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

  const begin = useCallback(() => {
    if (!config?.sessions) return null;
    session.current ??= aletApi.startSession(config.defaultLocale).then(
      (started) => started.token,
      () => null
    );
    return session.current;
  }, [config]);

  useEffect(() => {
    if (open) void begin();
  }, [open, begin, generation]);

  const token = useCallback(async () => {
    const got = await begin();
    if (got) return got;
    // So that trying again really does try again.
    session.current = null;
    throw new AletError(navigator.onLine === false ? "OFFLINE" : "OUTAGE");
  }, [begin]);
  const forget = useCallback(() => {
    session.current = null;
  }, []);

  // Above a phone's keyboard, not behind it.
  const [visible, setVisible] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const view = window.visualViewport;
    if (!open || !sheet || framed || !view) return;
    const update = () => setVisible({ height: view.height, top: view.offsetTop });
    update();
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update);
    return () => {
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update);
      setVisible(null);
    };
  }, [open, sheet, framed]);

  // A phone's Back button closes the chat, as people expect of a full screen.
  useEffect(() => {
    if (!open || !sheet || framed) return;
    let left = false;
    window.history.pushState({ ...(window.history.state as object | null), alet: true }, "");
    const onPop = () => {
      left = true;
      setOpen(false);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (!left && (window.history.state as { alet?: boolean } | null)?.alet) window.history.back();
    };
  }, [open, sheet, framed]);

  /** Whichever part scrolls: on a very short screen it is the whole panel. */
  const scrolling = useCallback(() => {
    const area = scroller.current;
    return area && getComputedStyle(area).overflowY === "visible" ? panel.current : area;
  }, []);

  const focusComposer = useCallback(() => {
    setDraft("");
    input.current?.focus();
  }, []);

  // A repeat is changed invisibly, or a screen reader would not say it again.
  const announce = useCallback((message: string) => setStatus((last) => (last === message ? `${message}\u00a0` : message)), []);

  const go = useCallback((view: View) => {
    if (view.name !== "privacy") fromFooter.current = false;
    const top = scrolling()?.scrollTop ?? 0;
    const id = nextId.current++;
    const from = placeOf(scroller.current?.contains(document.activeElement) ? document.activeElement : null);
    setProblem("");
    setUnseen(null);
    setStack((entries) => {
      const last = entries[entries.length - 1]!;
      return [...entries.slice(0, -1), { ...last, scroll: top, from }, { id, view, scroll: 0 }];
    });
  }, [scrolling]);

  const viewNow = current.view;
  const fromFooter = useRef(false);
  const back = useCallback(() => {
    setProblem("");
    returnTo.current =
      viewNow.name === "settings" ? settings.current : viewNow.name !== "privacy" ? null : draftNow.current.trim() ? input.current : fromFooter.current ? footerPrivacy.current : null;
    if (viewNow.name === "request" || viewNow.name === "report") {
      const phase = (saved.current.get(sendingId(viewNow)) as { phase?: string } | undefined)?.phase;
      if (!phase || phase === "editing" || phase === "review") announce(t.send.left);
    }
    setStack((entries) => (entries.length > 1 ? entries.slice(0, -1) : entries));
  }, [viewNow, announce]);

  const clear = useCallback(() => {
    // Waits for one still being started, so it is not left behind.
    const old = session.current;
    session.current = null;
    void old?.then((token) => token && aletApi.endSession(token)).catch(() => {});
    saved.current = new Map();
    setStack([{ id: nextId.current++, view: { name: "welcome" }, scroll: 0 }]);
    setDraft("");
    setTurns([]);
    setAbout(undefined);
    setUnseen(null);
    waiting.current = null;
    setProblem("");
    setPrefs(PLAIN);
    setGeneration((n) => n + 1);
    setStatus(t.clear.done);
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
      const box = scrolling();
      if (area && box) {
        box.scrollTop = current.scroll;
        (returnTo.current ?? landing(area, current.from) ?? area).focus({ preventScroll: true });
      }
    } else if (wasOpen.current) {
      launcher.current?.focus({ preventScroll: true });
    }
    returnTo.current = null;
    wasOpen.current = open;
    // Only when the screen changes: not while its scroll position is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current.id, generation]);

  const restore = useCallback(() => {
    const box = scrolling();
    const area = scroller.current;
    if (!box || !area) return;
    box.scrollTop = scrollNow.current;
    // Still where opening the screen left it, so the heading can take over.
    const at = document.activeElement;
    if (at === area || (fromNow.current && at?.matches(fromNow.current))) landing(area, fromNow.current)?.focus({ preventScroll: true });
  }, [scrolling]);
  const fromNow = useRef<string | undefined>();
  fromNow.current = current.from;
  const scrollNow = useRef(0);
  scrollNow.current = current.scroll;

  const ask = useCallback(
    (question: string, guide?: Turn["guide"], earlier?: string) => {
      // A second press while the same question is being answered adds nothing.
      if (waiting.current?.question === question && waiting.current.guide?.key === guide?.key) return;
      const turn = { id: nextId.current++, question, guide, key: newKey() };
      waiting.current = turn;
      // Asked again in the same words, a question follows what it followed before.
      setTurns((all) => {
        const last = all[all.length - 1];
        const asked = all.filter((x) => !smallTalk(x.question));
        const written = last && (saved.current.get(`answer:${last.id}`) as { type?: string; text?: string } | undefined);
        const draft = last?.question === question ? last.draft : written?.type === "HELP" ? written.text : undefined;
        return [...all, { ...turn, draft, earlier: earlier ?? (last?.question === question ? last.earlier : asked[asked.length - 1]?.question) }];
      });
      setAbout(undefined);
      setUnseen(null);
      if (viewNow.name !== "answer") go({ name: "answer" });
    },
    [go, viewNow]
  );
  const askAbout = useCallback((guide: NonNullable<Turn["guide"]>) => {
    setAbout(guide);
    input.current?.focus();
  }, []);
  const answered = useCallback(
    (turn: Turn) => {
      if (waiting.current?.id === turn.id) waiting.current = null;
      setDraft((now) => (now.replace(/\s+/g, " ").trim() === turn.question ? "" : now));
      requestAnimationFrame(() => {
        const box = scrolling()?.getBoundingClientRect();
        const at = document.getElementById(`alet-turn-${turn.id}`)?.getBoundingClientRect();
        if (box && at && (at.top > box.bottom - 40 || at.bottom < box.top + 40)) setUnseen(turn.id);
      });
    },
    [scrolling]
  );

  const stop = useCallback(
    (turn: Turn) => {
      if (waiting.current?.id === turn.id) waiting.current = null;
      setTurns((all) => all.filter((x) => x.id !== turn.id));
      if (turns.length === 1) back();
      else input.current?.focus();
    },
    [turns.length, back]
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    // Keep Tab inside only while this is a true full-screen dialog.
    if (event.key !== "Tab" || !sheet) return;
    const stops = Array.from(
      panel.current?.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex='0']") ?? []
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

  const max = config?.aiAnswers ? MAX_QUESTION : MAX_QUERY;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const query = draft.replace(/\s+/g, " ").trim();
    const refuse = (message: string) => {
      setProblem(message);
      input.current?.focus();
    };
    if (query.length < 2) return refuse(t.composer.tooShort);
    // As typed: joining the lines would hide a pasted email.
    if (looksLikeSecret(draft)) return refuse(t.composer.secret);
    if (query.length > max) return refuse(t.composer.tooLong(max));
    if (config?.aiAnswers) return ask(query, about);
    if (viewNow.name === "results" && viewNow.query === query) return; // already showing
    // The words stay in the box, so nothing is lost if the search fails.
    go({ name: "results", query });
  };

  const ctx: ViewContext | null = useMemo(
    () =>
      config && {
        config, framed, inApp: Boolean(inApp), writes: Boolean(inApp && config.aiAnswers && config.writingHelp), go, back, announce, clear, setSent, prefs, setPrefs, saved: saved.current, token, forget, focusComposer, close,
        turns, ask, askAbout, answered, stop, restore, refresh,
      },
    // `generation` is here because clearing replaces `saved.current`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, framed, inApp, go, back, announce, clear, prefs, generation, token, forget, focusComposer, close, turns, ask, askAbout, answered, stop, restore, refresh]
  );

  // Not when it is switched off: only when it should be here and is not.
  if (failed && !config) return framed ? null : <HelpLink />;
  if (!config?.enabled || !ctx) return null;

  const plainName = config.name.replace("™", "");
  // Two screens name themselves in the header; the rest say what they are for.
  const [heading, under] = t.header[current.view.name as keyof typeof t.header] ?? ["", ""];
  const left = max - draft.length;

  const classes = [s.root, sheet && s.sheet, framed && s.framed, inlineOnPhones && sheet && s.inline, inApp && s.inApp, prefs.roomy && s.roomy, prefs.large && s.large, prefs.reduceMotion && s.still];
  const privacyLink = (
    <button
      ref={footerPrivacy}
      type="button"
      className={s.link}
      onClick={() => {
        if (current.view.name === "privacy") return;
        fromFooter.current = true;
        go({ name: "privacy" });
      }}
    >
      {t.composer.privacy}
    </button>
  );

  const content = (
    <div
      ref={root}
      style={visible ? ({ "--alet-height": `${visible.height}px`, "--alet-top": `${visible.top}px` } as React.CSSProperties) : undefined}
      className={classes.filter(Boolean).join(" ")}
      lang="en-US"
      dir="ltr"
      data-public-alet
    >
      {!open && (
        <button ref={launcher} type="button" className={s.launcher} onClick={() => setOpen(true)} onPointerEnter={soon} onFocus={soon} aria-label={t.launcher(plainName)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- also served inside another site's frame */}
          <img src="/zoiko-icon.png" alt="" />
        </button>
      )}
      {open && (
        <div
          ref={panel}
          className={s.panel}
          {...(sheet
            ? { role: "dialog", "aria-modal": true, "aria-label": t.title(config.name) }
            : { role: "complementary", "aria-label": t.panel(config.name) })}
          onKeyDown={onKeyDown}
        >
          <div className={s.header}>
            {stack.length > 1 && (
              <button type="button" className={s.icon} onClick={back} aria-label={t.back}>
                <ArrowLeft size={22} aria-hidden />
              </button>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
            <img src="/zoiko-icon.png" alt="" />
            <div className={s.brand}>
              <h2 className={heading ? s.long : undefined}>{heading || t.title(config.name)}</h2>
              <p>{(!sent && under) || (config.aiAnswers ? t.subtitleAi : t.subtitle)}</p>
            </div>
            {!sheet && (
              <button type="button" className={s.icon} onClick={close} aria-label={t.minimize}>
                <Minus size={22} aria-hidden />
              </button>
            )}
            <button type="button" className={s.icon} onClick={close} aria-label={t.close}>
              <X size={22} aria-hidden />
            </button>
          </div>
          <div className={s.scope}>
            <p>{t.scope}</p>
            <button ref={settings} type="button" onClick={() => current.view.name !== "settings" && go({ name: "settings" })} aria-label={t.settings}>
              {t.settingsShort}
            </button>
          </div>

          <div ref={scroller} className={s.scroll} tabIndex={-1} role="group" aria-label={t.content}>
            <CurrentView key={`${generation}:${current.id}`} view={current.view} ctx={ctx} />
          </div>

          {unseen !== null && (
            <button
              type="button"
              className={`${s.button} ${s.unseen}`}
              onClick={() => {
                setUnseen(null);
                document.getElementById(`alet-turn-${unseen}`)?.querySelector<HTMLElement>("[data-view-title]")?.focus();
              }}
            >
              {t.newAnswer}
            </button>
          )}
          <div className={s.composer}>
            <label htmlFor="alet-query">{config.aiAnswers ? t.composer.askLabel : t.composer.label}</label>
            {about && (
              <p className={s.about}>
                <span id="alet-about">{t.composer.about(about.title)}</span>
                <button type="button" className={s.link} onClick={() => setAbout(undefined)}>
                  {t.composer.aboutClear}
                </button>
              </p>
            )}
            <form onSubmit={submit} role="search" noValidate className={problem ? s.wrong : undefined}>
              <textarea
                ref={input}
                id="alet-query"
                rows={Math.min(4, Math.max(1, draft.split("\n").length, Math.ceil(draft.length / 34)))}
                enterKeyHint={config.aiAnswers ? "send" : "search"}
                autoComplete="off"
                dir="auto"
                placeholder={!config.aiAnswers ? t.composer.placeholder : turns.length ? t.composer.followUp : t.composer.askPlaceholder}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  // Said at once, not only when it is about to be sent.
                  const secret = looksLikeSecret(e.target.value) ? t.composer.secret : "";
                  if (problem !== secret) setProblem(secret);
                }}
                onKeyDown={(e) => {
                  // Not while a word is still being composed, as in Japanese.
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  submit();
                }}
                aria-invalid={problem ? true : undefined}
                aria-describedby={[problem && "alet-problem", about && "alet-about", left < 100 && "alet-left", "alet-safety"].filter(Boolean).join(" ")}
              />
              {draft && (
                <button type="button" className={`${s.icon} ${s.clear}`} onClick={focusComposer} aria-label={t.composer.clear}>
                  <X size={18} aria-hidden />
                </button>
              )}
              <button type="submit" className={s.send} aria-label={config.aiAnswers ? t.composer.ask : t.composer.submit}>
                <ArrowRight size={20} aria-hidden />
              </button>
            </form>
            {left < 100 && (
              <p id="alet-left" className={left < 0 ? s.problem : s.muted}>
                {t.composer.left(left)}
              </p>
            )}
            {problem && (
              <p id="alet-problem" className={s.problem} role="alert">
                {problem}
              </p>
            )}
            {problem === t.composer.secret && config.links.signIn && (
              <p className={s.muted}>
                {t.composer.secretHelp} <Out link={config.links.signIn} />
              </p>
            )}
            <div className={s.footer}>
              <p id="alet-safety">{t.composer.safety}</p>
              <button type="button" className={s.link} onClick={() => current.view.name !== "contact" && go({ name: "contact" })}>
                {t.composer.support}
              </button>
              {privacyLink}
            </div>
          </div>
        </div>
      )}
      <div className={s.sr} {...(prefs.quiet ? {} : { role: "status", "aria-live": "polite", "aria-atomic": true })}>
        {open ? status : ""}
      </div>
    </div>
  );
  return framed ? content : createPortal(content, document.body);
}

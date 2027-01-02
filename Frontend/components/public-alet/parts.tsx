"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AletError, aletApi, used, type AletConfig, type AletErrorInfo, type AletErrorKind, type AletLink, type Excerpt, type GuideSummary, type Subject } from "./api";
import s from "./public-alet.module.css";
import { t } from "./text";

/** What the chat's screens share. */
export type View =
  | { name: "welcome" }
  | { name: "topics" }
  | { name: "topic"; id: string; label: string }
  | { name: "results"; query: string }
  | { name: "guide"; key: string; /** Steps can be marked off, for a guided fix. */ marks?: boolean; /** The problem it was opened for. */ problem?: string }
  | { name: "answer" }
  | { name: "security" }
  | { name: "problems" }
  | { name: "status" }
  | { name: "moving" }
  | { name: "goal"; id: string }
  | { name: "request"; kind: string; category?: string; /** Words to start from; the visitor can change them. */ message?: string; about?: string[] }
  | { name: "report"; subject: Subject; excerpt?: Excerpt }
  | { name: "start" }
  | { name: "route"; id: string }
  | { name: "plans" }
  | { name: "trust"; /** The statement to go to. */ key?: string; /** Or the topic. */ topic?: string }
  | { name: "contact" }
  | { name: "sales" }
  | { name: "privacy" }
  | { name: "clear" }
  | { name: "menu" }
  | { name: "settings" };

/** One question and the place its answer appears. */
export interface Turn {
  id: number;
  /** When it was asked. */
  at: number;
  question: string;
  /** Reused if the question is sent again after a lost reply. */
  key: string;
  guide?: { key: string; version: number; title: string };
  /** The question before it, for a follow-up such as "and for two?". */
  earlier?: string;
  /** What was last written for the reader, in case this asks to change it. */
  draft?: string;
  /** Asked aloud, so it is answered aloud. */
  spoken?: boolean;
}

/** A conversation that was left for a new one. history.ts says how long it is kept. */
export interface PastChat {
  id: number;
  title: string;
  /** When its last question was asked. */
  at: number;
  questions: number;
}

export interface Preferences {
  large: boolean;
  reduceMotion: boolean;
  roomy: boolean;
  /** Chosen in the header, for this chat only. */
  quiet: boolean;
}

export interface ViewContext {
  config: AletConfig;
  framed: boolean;
  /** Inside the mail app, which shows answers in a shorter form. */
  inApp: boolean;
  /** Whether it also writes emails, which it does only inside the mail app. */
  writes: boolean;
  go: (view: View) => void;
  back: () => void;
  announce: (message: string) => void;
  clear: () => void;
  /** Conversations that can be opened again, newest first. */
  chats: PastChat[];
  /** What the open conversation is called, once there is something in it. */
  chatTitle: string | null;
  newChat: () => void;
  openChat: (id: number) => void;
  /** Whether what is on screen has been sent, so the header stops asking for a review. */
  setSent: (sent: boolean) => void;
  prefs: Preferences;
  setPrefs: (prefs: Preferences) => void;
  /** Lists already loaded, so Back shows the same results without asking again. */
  saved: Map<string, unknown>;
  /** The guest session's token, starting one if needed. */
  token: () => Promise<string>;
  /** Drops a session the server says has ended. */
  forget: () => void;
  focusComposer: () => void;
  /** Closes the window. The conversation is still there when it is opened again. */
  close: () => void;
  /** This visit's questions, oldest first. */
  turns: Turn[];
  ask: (question: string, guide?: Turn["guide"], earlier?: string) => void;
  /** Ties the next question to one guide. */
  askAbout: (guide: NonNullable<Turn["guide"]>) => void;
  /** An answer has arrived, so the box can be emptied and the visitor told. */
  answered: (turn: Turn) => void;
  /** Gives up on a question that is still being answered. */
  stop: (turn: Turn) => void;
  /** Puts the screen back where it was, once what it shows has loaded. */
  restore: () => void;
  /** Asks again what is switched on, after something was refused. */
  refresh: () => void;
}

const SCREENS = ["plans", "status", "moving", "problems", "start"];
/** Whether staff have stopped a screen. One that is off is not offered. */
export const screenOn = (ctx: ViewContext, name: string) => !SCREENS.includes(name) || ctx.config.screens.includes(name);

/** Something extra that a screen can do without: nothing is said if it fails. */
export function useQuiet<T>(load: (signal: AbortSignal) => Promise<T>): T | null {
  const [data, setData] = useState<T | null>(null);
  const first = useRef(load);
  useEffect(() => {
    const controller = new AbortController();
    first.current(controller.signal).then((d) => !controller.signal.aborted && setData(d), () => {});
    return () => controller.abort();
  }, []);
  return data;
}

/** Of these items, the ones that are still published as they were. */
export async function stillCurrent<T extends { key: string; version: number }>(items: T[], signal: AbortSignal): Promise<T[]> {
  if (items.length === 0) return items;
  const { current } = await aletApi.current(items.map((i) => `${i.key}@${i.version}`), signal);
  return items.filter((i) => current.includes(`${i.key}@${i.version}`));
}

/**
 * For things that are safe to repeat: if the session has ended, one more try
 * with a new one. Never used to send a request or report.
 */
export async function withSession<T>(ctx: ViewContext, work: (token: string) => Promise<T>): Promise<T> {
  try {
    return await work(await ctx.token());
  } catch (error) {
    if (!(error instanceof AletError) || error.kind !== "SESSION") throw error;
    ctx.forget();
    return work(await ctx.token());
  }
}

/** State that survives leaving a screen and coming back, until clearing. */
export function useKept<T>(ctx: ViewContext, id: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (ctx.saved.get(id) as T | undefined) ?? initial);
  const { saved } = ctx;
  const set = useCallback(
    (next: T) => {
      saved.set(id, next);
      setValue(next);
    },
    [saved, id]
  );
  return [value, set];
}

const problemText = (kind: AletErrorKind) => t.problem[kind as keyof typeof t.problem] ?? t.problem.OUTAGE;

const LINK_FRESH_MS = 60_000;

/** A real link. It opens a new tab, and says so, so that the chat is not lost. */
export function Out({ link: given, primary, card }: { link: AletLink; primary?: boolean; /** Shown as a card with this title. */ card?: string }) {
  const [link, setLink] = useState<AletLink | null>(given);
  const known = useRef(Date.now());
  useEffect(() => {
    setLink(given);
    known.current = Date.now();
  }, [given]);
  // One that has been on screen for a while is checked when somebody is about
  // to use it, before the press: a new tab cannot wait for an answer.
  const soon = () => {
    if (Date.now() - known.current < LINK_FRESH_MS) return;
    known.current = Date.now();
    aletApi.link(given.key).then(setLink, (error: unknown) => {
      if (error instanceof AletError && error.kind === "UNVERIFIED") setLink(null);
    });
  };
  if (!link) return <span role="status">{t.linkGone}</span>;
  // The API only sends named addresses. Checked here as well, so that
  // nothing else can ever be opened from the chat.
  if (!/^(?:https:\/\/|mailto:|http:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$))/i.test(link.url)) return null;
  const tab = !link.url.startsWith("mailto:");
  return (
    <a
      className={card ? s.card : `${s.button} ${primary ? s.primary : ""}`}
      href={link.url}
      {...(tab ? { target: "_blank" } : {})}
      rel="noopener noreferrer"
      onPointerEnter={soon}
      onFocus={soon}
      data-link={link.key}
    >
      {card ? (
        <span>
          <strong>{card}</strong>{" "}
          <span>
            {link.label}
            {tab ? t.newTab : ""}
          </span>
        </span>
      ) : (
        <>
          {link.label}
          {tab ? t.newTab : ""}
        </>
      )}
    </a>
  );
}

/** `kind` is the form that could not be used, for the right team's address. */
export function Fallback({ ctx, kind }: { ctx: ViewContext; kind?: string }) {
  const { help, support: general, privacyContact, sales } = ctx.config.links;
  const support = (kind === "PRIVACY" ? privacyContact : kind === "SALES" ? sales : null) ?? general;
  return (
    <div className={s.row}>
      {help && <Out link={help} />}
      {support && <Out link={support} />}
    </div>
  );
}

/** The main things a visitor can do, as on the first screen. */
export function MainChoices({ ctx, labelledBy, label }: { ctx: ViewContext; labelledBy?: string; label?: string }) {
  const pick = (event: string, view: View) => () => {
    used(event);
    ctx.go(view);
  };
  return (
    <ul className={s.cards} aria-labelledby={labelledBy} aria-label={label}>
      <Card action="explore_features" {...t.welcome.explore} onClick={pick("quick_explore", { name: "topics" })} />
      {screenOn(ctx, "plans") && <Card action="compare_plans" {...t.welcome.plans} onClick={pick("quick_plans", { name: "plans" })} />}
      <Card action="security_privacy" {...t.welcome.trust} onClick={pick("quick_trust", { name: "trust" })} />
      <Card action="contact_team" {...t.welcome.contact} onClick={pick("quick_contact", { name: "contact" })} />
    </ul>
  );
}

/** Something to quote to support, with a button to copy it. */
export function Reference({ ctx, value }: { ctx: ViewContext; value: string }) {
  const [said, setSaid] = useState("");
  const say = (words: string) => {
    setSaid(words);
    ctx.announce(words);
  };
  return (
    <>
      <bdi>{value}</bdi>{" "}
      <button type="button" className={s.link} onClick={() => void (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error("no clipboard"))).then(() => say(t.send.copied), () => say(t.send.notCopied))}>
        {t.send.copy}
      </button>{" "}
      {said}
    </>
  );
}

/** A published incident is mentioned before anybody starts on the steps. */
export function IncidentNote({ ctx, about }: { ctx: ViewContext; about?: string }) {
  return (
    <div className={`${s.warning} ${s.stack}`} data-incident>
      <p>
        {about && `${about}: `}
        {t.problems.incident}
      </p>
      <button type="button" className={s.button} onClick={() => ctx.go({ name: "status" })}>
        {t.answer.route.status.action}
      </button>
    </div>
  );
}

/** `take` moves focus here on appearing, for a step within one screen. */
export function Title({ children, take }: { children: ReactNode; take?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (take) heading.current?.focus();
  }, [take]);
  return (
    <h3 ref={heading} tabIndex={-1} data-view-title>
      {children}
    </h3>
  );
}

/** Counts down a wait the server asked for, so the button is not a dead end. */
function useWait(seconds: number | undefined): number {
  const [left, setLeft] = useState(seconds ?? 0);
  useEffect(() => {
    if (!seconds) return;
    const until = Date.now() + seconds * 1000;
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [seconds]);
  return left;
}

interface Failure {
  kind: AletErrorKind;
  info: AletErrorInfo;
}

function Problem({ failure: { kind, info }, ctx, retry, otherwise, saying }: { failure: Failure; ctx: ViewContext; retry: () => void; otherwise?: ReactNode; /** In this screen's own words, when it is this screen that cannot load. */ saying?: string }) {
  const { title, text } = problemText(kind);
  const wait = useWait(info.retryAfter);
  // Asking again would give the same answer.
  const final = ["SOURCE_REVOKED", "UNVERIFIED", "SENSITIVE", "LIMIT", "INVALID"].includes(kind);
  const { help, support } = ctx.config.links;
  return (
    <div className={s.stack} data-problem={kind}>
      <div className={`${s.warning} ${s.alert}`}>
        <Title>{title}</Title>
        <p>{kind === "OUTAGE" && saying ? saying : text}</p>
        {wait > 0 && <p>{t.wait(wait)}</p>}
      </div>
      {/* First, so they are in sight on a small screen. */}
      <div className={s.row}>
        {info.replacement && (
          <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "guide", key: info.replacement!.key })}>
            {t.guide.replacement(info.replacement.title)}
          </button>
        )}
        {final ? (
          <button type="button" className={`${s.button} ${info.replacement ? "" : s.primary}`} onClick={() => ctx.go({ name: "topics" })}>
            {t.browse}
          </button>
        ) : (
          <>
            <button type="button" className={`${s.button} ${s.primary}`} onClick={() => wait === 0 && retry()} aria-disabled={wait > 0}>
              {kind === "LOST" || kind === "SLOW" ? t.answer.checkFirst : t.retry}
            </button>
            <button type="button" className={s.button} onClick={ctx.close}>
              {t.closeChat}
            </button>
          </>
        )}
      </div>
      {otherwise && <div className={s.row}>{otherwise}</div>}
      {(support || !final) && (
        <ul className={s.cards}>
          {!final && !otherwise && (
            // The chat's own guides may be out of reach too, so the help page comes first.
            help ? <li><Out link={help} card={t.browsePublished} /></li> : <Card title={t.browsePublished} text={t.browseText} onClick={() => ctx.go({ name: "topics" })} />
          )}
          {support && <li><Out link={support} card={t.contactSupport} /></li>}
        </ul>
      )}
      {!final && <p className={s.muted}>{t.noResend}</p>}
      {kind === "OUTAGE" && info.requestId && (
        <p className={s.muted}>
          {t.problemReference} <Reference ctx={ctx} value={info.requestId} />
        </p>
      )}
    </div>
  );
}

/** How often a screen that states facts asks whether they still hold. */
const FRESH_MS = 60_000;

/**
 * Loads a view's data. Nothing retries by itself, and a reply that arrives
 * after the visitor has moved on or cleared the chat is ignored.
 */
export function Load<T>({ ctx, id, keep, recheck, waiting, saying, otherwise, load, done, until, onReturn, watch, failed, children }: {
  ctx: ViewContext;
  id: string;
  keep?: boolean;
  /** Asks whether something kept may still be shown; null when it may not. */
  recheck?: (data: T, signal: AbortSignal) => Promise<T | null>;
  waiting: ReactNode;
  /** Said to a screen reader while a longer wait goes on. */
  saying?: string;
  /** Another way forward, offered when loading fails. */
  otherwise?: ReactNode;
  load: (signal: AbortSignal) => Promise<T>;
  done: (data: T) => string;
  /** When what was loaded stops being true, so that it is asked for again. */
  until?: (data: T) => string | null;
  /** Ask again when the visitor comes back to this browser tab. */
  onReturn?: boolean | "keep"; // "keep": stays on screen if that fails
  /** When this changes, what is kept is checked again. */
  watch?: number;
  /** What to say, in this screen's own words, when it cannot load. */
  failed?: string;
  /** `doubt`: this could not be checked again just now, so nothing may be acted on. */
  children: (data: T, doubt: boolean, again: () => void) => ReactNode;
}) {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [doubt, setDoubt] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef({ ctx, load, done, recheck, saying });
  latest.current = { ctx, load, done, recheck, saying };
  // Pressing "Try again" removes the button, so focus has to be put somewhere.
  const refocus = useRef(false);
  const wasOffline = useRef(false);
  const cameBack = useRef(false);
  const shown = useRef<T | null>(null);
  /** Somebody pressed "Check again", so the result is said even if it is the same. */
  const pressed = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const now = latest.current;
    const kept = keep && attempt === 0 ? (now.ctx.saved.get(id) as T | undefined) : undefined;
    setFailure(null);
    if (refocus.current) box.current?.focus();
    if (kept === undefined && now.saying) now.ctx.announce(now.saying);
    const work = kept === undefined ? now.load(controller.signal) : now.recheck ? now.recheck(kept, controller.signal) : Promise.resolve(kept);
    work
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result === null) {
          now.ctx.saved.delete(id);
          setFailure({ kind: "SOURCE_REVOKED", info: {} });
          now.ctx.announce(problemText("SOURCE_REVOKED").title);
          return;
        }
        if (keep) now.ctx.saved.set(id, result);
        cameBack.current = kept !== undefined;
        const before = shown.current;
        shown.current = result;
        setData(result);
        setDoubt(false);
        if (kept !== undefined) return;
        const message = latest.current.done(result);
        // Asked again by itself and nothing is different: nothing to say.
        if (before !== null && !pressed.current && !refocus.current && !wasOffline.current && message === latest.current.done(before)) return;
        pressed.current = false;
        now.ctx.announce(wasOffline.current ? `${t.restored} ${message}` : message);
        wasOffline.current = false;
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const kind = error instanceof AletError ? error.kind : "OUTAGE";
        const lost = kind === "OFFLINE" || kind === "OUTAGE" || kind === "RATE_LIMITED";
        if (onReturn === "keep" && lost && shown.current !== null) {
          setDoubt(true);
          now.ctx.announce(t.doubt);
          refocus.current = false;
          return;
        }
        shown.current = null;
        setData(null);
        setFailure({ kind, info: error instanceof AletError ? error.info : {} });
        wasOffline.current = kind === "OFFLINE";
        now.ctx.announce(problemText(kind).title);
        // Something may have been switched off since the chat opened.
        if (kind === "OUTAGE" || kind === "AI_DOWN" || kind === "REFUSED") now.ctx.refresh();
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `onReturn` never changes
  }, [id, keep, attempt]);

  // Quietly: a failed check here leaves things as they are until the next one.
  useEffect(() => {
    const { recheck: check, ctx: now } = latest.current;
    const kept = shown.current;
    if (watch === undefined || !check || kept === null) return;
    const controller = new AbortController();
    check(kept, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result === null) {
          now.saved.delete(id);
          shown.current = null;
          setData(null);
          setFailure({ kind: "SOURCE_REVOKED", info: {} });
          return;
        }
        now.saved.set(id, result);
        shown.current = result;
        setData(result);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [watch, id]);

  // Once it is on the page, so that there is something to scroll.
  useLayoutEffect(() => {
    if (data === null || !cameBack.current) return;
    cameBack.current = false;
    latest.current.ctx.restore();
  }, [data]);

  // Only after "Try again": otherwise focus stays where the visitor put it.
  useEffect(() => {
    if (!refocus.current || (data === null && failure === null)) return;
    refocus.current = false;
    box.current?.querySelector<HTMLElement>("[data-view-title]")?.focus();
  }, [data, failure]);

  const ends = data !== null ? (until?.(data) ?? null) : null;
  useEffect(() => {
    const again = () => setAttempt((n) => n + 1);
    const wait = ends ? new Date(ends).getTime() - Date.now() : NaN;
    // Timers cannot be longer than about 24 days, and none here need to be.
    const timer = wait > 0 && wait < 2_000_000_000 ? setTimeout(again, wait + 500) : undefined;
    let left = 0;
    const seen = () => {
      if (document.visibilityState === "hidden") left = Date.now();
      else if (left && Date.now() - left > 60_000) {
        again();
        left = 0;
        // The links and what is switched on may have changed as well.
        latest.current.ctx.refresh();
      }
    };
    if (onReturn) {
      document.addEventListener("visibilitychange", seen);
      window.addEventListener("online", again);
    }
    // While somebody is reading: what is withdrawn goes within a minute or so.
    const often = onReturn ? setInterval(() => document.visibilityState === "visible" && again(), FRESH_MS) : undefined;
    return () => {
      clearTimeout(timer);
      clearInterval(often);
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [ends, onReturn]);

  const again = useCallback(() => {
    pressed.current = true;
    setAttempt((n) => n + 1);
  }, []);
  const retry = useCallback(() => {
    refocus.current = true;
    shown.current = null;
    setData(null);
    setAttempt((n) => n + 1);
  }, []);
  return (
    <div ref={box} tabIndex={-1} className={`${s.stack} ${s.load}`}>
      {failure ? (
        <Problem failure={failure} ctx={ctx} retry={retry} otherwise={otherwise} saying={failed} />
      ) : data === null ? (
        <div className={s.muted}>{waiting}</div>
      ) : (
        <>
          {doubt && (
            <div className={`${s.warning} ${s.stack}`} data-doubt>
              <p>{t.doubt}</p>
              <button type="button" className={s.button} onClick={again}>
                {t.checkAgain}
              </button>
            </div>
          )}
          {children(data, doubt, again)}
        </>
      )}
    </div>
  );
}

/** `number` is a small badge for one of a few set choices. */
export function Card({ title, text, note, onClick, action, number, over }: { title: string; text?: string; note?: string; onClick: () => void; action?: string; number?: number; /** A small line above the title. */ over?: string }) {
  return (
    <li>
      <button type="button" className={s.card} onClick={onClick} data-action={action}>
        {number !== undefined && (
          <span className={s.badge} aria-hidden>
            {number}
          </span>
        )}
        <span>
          {over && (
            <>
              <span className={s.over}>{over}</span>{" "}
            </>
          )}
          <strong>{title}</strong>
          {text && <span>{text}</span>}
          {note && <span>{note}</span>}
        </span>
      </button>
    </li>
  );
}

/** A way on that is not the main one: a line of text with an arrow. */
export function Next({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className={s.next} onClick={onClick}>
      {children}
    </button>
  );
}

export function GuideList({ guides, ctx }: { guides: GuideSummary[]; ctx: ViewContext }) {
  return (
    <ul className={s.cards}>
      {guides.map((g) => (
        <Card
          key={g.key}
          title={g.title}
          text={g.summary}
          note={t.guide.card(ctx.config.topics.find((topic) => topic.id === g.topic)?.label, g.version)}
          onClick={() => ctx.go({ name: "guide", key: g.key })}
        />
      ))}
    </ul>
  );
}

export const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** "Today", or the date for anything older. */
export const dayOf = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? t.today : date(new Date(at).toISOString()));

/** Opens the support form with something to start from, or the contact page. */
export function AskTeam({ ctx, category, message, label, primary }: { ctx: ViewContext; category?: string; message?: string; label?: string; primary?: boolean }) {
  const hasForm = ctx.config.forms.some((f) => f.kind === "SUPPORT");
  return (
    <button
      type="button"
      className={`${s.button} ${primary ? s.primary : ""}`}
      onClick={() => ctx.go(hasForm ? { name: "request", kind: "SUPPORT", category, message } : { name: "contact" })}
    >
      {label ?? t.contact.title}
    </button>
  );
}

/** One choice from a list, with a visible label. */
export function Choice({ id, label, value, onChange, options, empty }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ id: string; label: string }>;
  empty: string;
}) {
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Steps a visitor can mark for themselves. "Looked at" or "skipped", never
 * passed or failed: nothing here has been checked.
 */
export function StepMarks({ ctx, id, steps }: { ctx: ViewContext; id: string; steps: string[] }) {
  const [marks, setMarks] = useKept<Record<number, "done" | "skipped" | "still" | undefined>>(ctx, `steps:${id}`, {});
  const count = Object.values(marks).filter(Boolean).length;
  const mark = (i: number, next: "done" | "skipped" | "still") => {
    const off = marks[i] === next;
    setMarks({ ...marks, [i]: off ? undefined : next });
    ctx.announce(off ? t.steps.unmarked(i + 1) : t.steps.marked(i + 1, t.steps[next]));
  };
  return (
    <>
      <ol className={s.steps}>
        {steps.map((step, i) => (
          <li key={step}>
            <span id={`alet-step-${i}`}>
              <span className={s.step}>{t.steps.step(i + 1, steps.length)}</span> {step}
            </span>
            <div className={s.row} role="group" aria-labelledby={`alet-step-${i}`}>
              {(["done", "skipped", "still"] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  className={s.toggle}
                  aria-pressed={marks[i] === each}
                  onClick={() => mark(i, each)}
                >
                  {t.steps[each]}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ol>
      <p className={s.muted}>{t.steps.count(count, steps.length)}</p>
      {Object.values(marks).includes("still") && (
        <div className={`${s.block} ${s.stack}`} data-still>
          <p>{t.steps.stillHelp}</p>
          <AskTeam ctx={ctx} />
        </div>
      )}
    </>
  );
}

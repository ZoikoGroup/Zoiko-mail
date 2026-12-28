"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AletError, aletApi, type AletConfig, type AletErrorKind, type AletLink, type Article, type GuideSummary } from "./api";
import s from "./public-alet.module.css";

export type View =
  | { name: "welcome" }
  | { name: "topics" }
  | { name: "topic"; id: string; label: string }
  | { name: "results"; query: string }
  | { name: "guide"; key: string }
  | { name: "start" }
  | { name: "plans" }
  | { name: "trust" }
  | { name: "contact" }
  | { name: "privacy" }
  | { name: "clear" }
  | { name: "settings" };

export interface Preferences {
  reduceMotion: boolean;
  roomy: boolean;
  quiet: boolean;
}

export interface ViewContext {
  config: AletConfig;
  framed: boolean;
  go: (view: View) => void;
  back: () => void;
  announce: (message: string) => void;
  clear: () => void;
  prefs: Preferences;
  setPrefs: (prefs: Preferences) => void;
  /** Lists already loaded, so Back shows the same results without asking again. */
  saved: Map<string, unknown>;
}

const PROBLEM: Record<Exclude<AletErrorKind, "SENSITIVE" | "INVALID">, { title: string; text: string }> = {
  OFFLINE: { title: "Connection interrupted", text: "You appear to be offline. Check your connection, then try again." },
  RATE_LIMITED: { title: "Too many requests", text: "Please wait a short while, then try again." },
  OUTAGE: { title: "Chat help is not available right now", text: "This is about the chat only. The links below still work." },
  SOURCE_REVOKED: { title: "This guide is no longer available", text: "It has been withdrawn, so I won't show an older copy." },
  UNVERIFIED: { title: "I can't verify that", text: "I couldn't find an approved, published guide for it." },
};

/** A real link. Inside the website's frame it opens a new tab, and says so. */
export function Out({ link, framed, primary }: { link: AletLink; framed: boolean; primary?: boolean }) {
  const email = link.url.startsWith("mailto:");
  const tab = framed && !email;
  return (
    <a
      className={`${s.button} ${primary ? s.primary : ""}`}
      href={link.url}
      {...(tab ? { target: "_blank" } : {})}
      rel="noopener noreferrer"
      data-link={link.key}
    >
      {link.label}
      {tab ? " (opens a new tab)" : ""}
    </a>
  );
}

function Fallback({ ctx }: { ctx: ViewContext }) {
  const { help, support } = ctx.config.links;
  return (
    <div className={s.row}>
      {help && <Out link={help} framed={ctx.framed} />}
      {support && <Out link={support} framed={ctx.framed} />}
    </div>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <h3 tabIndex={-1} data-view-title>
      {children}
    </h3>
  );
}

function Problem({ kind, ctx, retry }: { kind: AletErrorKind; ctx: ViewContext; retry: () => void }) {
  const { title, text } = PROBLEM[kind as keyof typeof PROBLEM] ?? PROBLEM.OUTAGE;
  const final = kind === "SOURCE_REVOKED" || kind === "UNVERIFIED";
  return (
    <div className={s.stack} data-problem={kind}>
      <Title>{title}</Title>
      <p>{text}</p>
      <div className={s.row}>
        {final ? (
          <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "topics" })}>
            Browse help topics
          </button>
        ) : (
          <button type="button" className={`${s.button} ${s.primary}`} onClick={retry}>
            Try again
          </button>
        )}
      </div>
      <Fallback ctx={ctx} />
    </div>
  );
}

/**
 * Loads a view's data. Nothing retries by itself, and a reply that arrives
 * after the visitor has moved on or cleared the chat is ignored.
 */
function Load<T>({
  ctx,
  id,
  keep,
  waiting,
  load,
  done,
  children,
}: {
  ctx: ViewContext;
  id: string;
  keep?: boolean;
  waiting: string;
  load: (signal: AbortSignal) => Promise<T>;
  done: (data: T) => string;
  children: (data: T) => ReactNode;
}) {
  const [data, setData] = useState<T | null>(() => (keep ? ((ctx.saved.get(id) as T | undefined) ?? null) : null));
  const [problem, setProblem] = useState<AletErrorKind | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ ctx, load, done });
  latest.current = { ctx, load, done };
  const hadData = useRef(data !== null);

  useEffect(() => {
    if (hadData.current) return;
    const controller = new AbortController();
    setProblem(null);
    latest.current
      .load(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (keep) latest.current.ctx.saved.set(id, result);
        setData(result);
        latest.current.ctx.announce(latest.current.done(result));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const kind = error instanceof AletError ? error.kind : "OUTAGE";
        setProblem(kind);
        latest.current.ctx.announce((PROBLEM[kind as keyof typeof PROBLEM] ?? PROBLEM.OUTAGE).title);
      });
    return () => controller.abort();
  }, [id, keep, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (problem) return <Problem kind={problem} ctx={ctx} retry={retry} />;
  if (data === null) return <p className={s.muted}>{waiting}</p>;
  return <>{children(data)}</>;
}

function Card({ title, text, onClick, action }: { title: string; text: string; onClick: () => void; action?: string }) {
  return (
    <li>
      <button type="button" className={s.card} onClick={onClick} data-action={action}>
        <strong>{title}</strong>
        <span>{text}</span>
      </button>
    </li>
  );
}

function GuideList({ guides, ctx }: { guides: GuideSummary[]; ctx: ViewContext }) {
  return (
    <ul className={s.cards}>
      {guides.map((g) => (
        <Card key={g.key} title={g.title} text={g.summary} onClick={() => ctx.go({ name: "guide", key: g.key })} />
      ))}
    </ul>
  );
}

function Welcome({ ctx }: { ctx: ViewContext }) {
  return (
    <>
      <div className={s.bubble}>
        <Title>Hi, I’m {ctx.config.name.replace("™", "")}, the Zoiko Mail virtual assistant.</Title>
        <p style={{ marginBlockStart: 6 }}>
          I can explain the platform and guide you to product and support information. This public chat cannot access your
          inbox.
        </p>
      </div>
      <ul className={s.cards} aria-label="What would you like to do?">
        <Card action="explore_features" title="Explore Zoiko Mail" text="Discover features and workflows" onClick={() => ctx.go({ name: "topics" })} />
        <Card action="compare_plans" title="Compare plans" text="Find published pricing" onClick={() => ctx.go({ name: "plans" })} />
        <Card action="security_privacy" title="Security and privacy" text="Understand safeguards and AI controls" onClick={() => ctx.go({ name: "trust" })} />
        <Card action="contact_team" title="Contact the team" text="Sales and support options" onClick={() => ctx.go({ name: "contact" })} />
      </ul>
      <button type="button" className={s.link} onClick={() => ctx.go({ name: "start" })}>
        New here? See how to get started
      </button>
    </>
  );
}

function Topics({ ctx }: { ctx: ViewContext }) {
  return (
    <Load
      ctx={ctx}
      id="topics"
      keep
      waiting="Loading help topics…"
      load={(signal) => aletApi.topics(signal)}
      done={({ topics }) => (topics.length ? `${topics.length} help topics` : "No published guides yet")}
    >
      {({ topics }) =>
        topics.length ? (
          <>
            <Title>What can I help you find?</Title>
            <ul className={s.cards}>
              {topics.map((t) => (
                <Card key={t.id} title={t.label} text={t.description} onClick={() => ctx.go({ name: "topic", id: t.id, label: t.label })} />
              ))}
            </ul>
            <p className={s.muted}>I only show guides that Zoiko Mail has published.</p>
          </>
        ) : (
          <>
            <Title>No guides are published yet</Title>
            <p>I only show approved guides, and there are none to show right now.</p>
            <Fallback ctx={ctx} />
          </>
        )
      }
    </Load>
  );
}

function TopicView({ ctx, id, label }: { ctx: ViewContext; id: string; label: string }) {
  return (
    <Load
      ctx={ctx}
      id={`topic:${id}`}
      keep
      waiting="Loading guides…"
      load={(signal) => aletApi.topicGuides(id, signal)}
      done={({ guides }) => `${label}: ${guides.length} ${guides.length === 1 ? "guide" : "guides"}`}
    >
      {({ guides }) => (
        <>
          <Title>{label}</Title>
          {guides.length ? <GuideList guides={guides} ctx={ctx} /> : <NoMatch ctx={ctx} />}
        </>
      )}
    </Load>
  );
}

function NoMatch({ ctx }: { ctx: ViewContext }) {
  return (
    <>
      <p>I couldn’t find a matching published guide, and I won’t guess. Try another word or topic, or contact support.</p>
      <div className={s.row}>
        <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "topics" })}>
          Browse help topics
        </button>
      </div>
      <Fallback ctx={ctx} />
    </>
  );
}

function Results({ ctx, query }: { ctx: ViewContext; query: string }) {
  type Found = { guides: GuideSummary[]; page: number; hasMore: boolean };
  const id = `results:${query}`;
  const [more, setMore] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const loadMore = async (now: Found) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const next = await aletApi.search(query, now.page + 1);
      const seen = new Set(now.guides.map((g) => g.key));
      const found = {
        guides: [...now.guides, ...next.results.filter((g) => !seen.has(g.key))],
        page: now.page + 1,
        hasMore: next.hasMore,
      };
      ctx.saved.set(id, found);
      setMore(found);
      ctx.announce(`${found.guides.length} guides shown`);
    } catch {
      setFailed(true);
      ctx.announce("More guides could not be loaded");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Load<Found>
      ctx={ctx}
      id={id}
      keep
      waiting="Searching published guides…"
      load={async (signal) => {
        const first = await aletApi.search(query, 1, signal);
        return { guides: first.results, page: 1, hasMore: first.hasMore };
      }}
      done={({ guides }) =>
        guides.length ? `${guides.length} matching ${guides.length === 1 ? "guide" : "guides"}` : "No matching published guide"
      }
    >
      {(first) => {
        const found = more ?? first;
        return (
          <>
            <Title>
              Results for “<bdi>{query}</bdi>”
            </Title>
            {found.guides.length ? (
              <>
                <p>
                  {found.guides.length === 1
                    ? "Here is a published guide that matches your question."
                    : "Here are published guides that match your question."}
                </p>
                <GuideList guides={found.guides} ctx={ctx} />
                {found.hasMore && (
                  <button type="button" className={s.button} onClick={() => void loadMore(found)} aria-disabled={busy}>
                    {busy ? "Loading…" : "Show more guides"}
                  </button>
                )}
                {failed && <p className={s.problem}>More guides could not be loaded. Please try again.</p>}
              </>
            ) : (
              <NoMatch ctx={ctx} />
            )}
          </>
        );
      }}
    </Load>
  );
}

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

function Source({ article }: { article: Article }) {
  return (
    <p className={s.source}>
      Source: Zoiko Mail{article.publishedAt ? `, published ${date(article.publishedAt)}` : ""}, version {article.version}.{" "}
      {article.reviewedAt ? `Reviewed ${date(article.reviewedAt)}.` : <strong>Demo wording, not yet reviewed.</strong>}
    </p>
  );
}

function Body({ article, ctx }: { article: Article; ctx: ViewContext }) {
  return (
    <>
      {article.warning && (
        <p className={s.warning}>
          <strong>Important: </strong>
          {article.warning}
        </p>
      )}
      {article.background.length > 0 && (
        <div className={s.stack}>
          <h4>In general</h4>
          {article.background.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <h4>In Zoiko Mail</h4>
        </div>
      )}
      {article.paragraphs.map((p) => (
        <p key={p}>{p}</p>
      ))}
      {article.steps.length > 0 && (
        <ol className={s.steps}>
          {article.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {article.links.length > 0 && (
        <div className={s.row}>
          {article.links.map((link) => (
            <Out key={link.key} link={link} framed={ctx.framed} primary />
          ))}
        </div>
      )}
    </>
  );
}

function Guide({ ctx, id }: { ctx: ViewContext; id: string }) {
  return (
    // Not kept: a guide is asked for again each time, so one withdrawn while
    // the chat is open is never shown from memory.
    <Load ctx={ctx} id={`guide:${id}`} waiting="Opening the guide…" load={(signal) => aletApi.article(id, signal)} done={(a) => `Guide: ${a.title}`}>
      {(article) => (
        <>
          <Title>{article.title}</Title>
          <Body article={article} ctx={ctx} />
          <Source article={article} />
        </>
      )}
    </Load>
  );
}

function Start({ ctx }: { ctx: ViewContext }) {
  return (
    <Load ctx={ctx} id="start" keep waiting="Loading setup routes…" load={(signal) => aletApi.onboarding(signal)} done={() => "Four ways to get started"}>
      {({ routes }) => (
        <>
          <Title>How would you like to get started?</Title>
          {routes.map((r) => (
            <section key={r.id} className={`${s.block} ${s.stack}`} data-route={r.id}>
              <h4>{r.title}</h4>
              <p>{r.description}</p>
              {!r.action && (
                <p className={s.muted}>
                  This can’t be started from here right now.{r.guideKey ? " You can still read what is involved." : ""}
                </p>
              )}
              <div className={s.row}>
                {r.guideKey && (
                  <button type="button" className={s.button} onClick={() => ctx.go({ name: "guide", key: r.guideKey! })}>
                    Read the steps<span className={s.sr}>: {r.title}</span>
                  </button>
                )}
                {r.action && <Out link={r.action} framed={ctx.framed} primary />}
              </div>
            </section>
          ))}
          <p className={s.muted}>
            You’ll leave this chat and continue on Zoiko Mail’s secure account pages. Keep passwords and verification codes out
            of this conversation.
          </p>
        </>
      )}
    </Load>
  );
}

function Trust({ ctx }: { ctx: ViewContext }) {
  const { privacy, support } = ctx.config.links;
  return (
    <Load ctx={ctx} id="trust" waiting="Checking approved sources…" load={(signal) => aletApi.claims(signal)} done={() => "Security and privacy information"}>
      {({ topics }) => (
        <>
          <Title>Security and privacy</Title>
          <p>I only state what has been approved for publication. Where nothing is, I say so.</p>
          {topics.map((t) => (
            <section key={t.id} className={`${s.block} ${s.stack}`} data-claim-topic={t.id}>
              <h4>{t.label}</h4>
              {t.status === "UNVERIFIED" ? (
                <p>I can’t confirm this from approved public sources.</p>
              ) : (
                t.claims.map((c) => (
                  <div key={c.key} className={s.stack}>
                    <p>
                      <strong>{c.title}</strong>
                    </p>
                    <Body article={c} ctx={ctx} />
                    <Source article={c} />
                  </div>
                ))
              )}
            </section>
          ))}
          <p className={s.muted}>Need formal evidence for a review? Ask the team. Please don’t send passwords, keys or incident details.</p>
          <div className={s.row}>
            {privacy && <Out link={privacy} framed={ctx.framed} />}
            {support && <Out link={support} framed={ctx.framed} />}
          </div>
        </>
      )}
    </Load>
  );
}

function Plans({ ctx }: { ctx: ViewContext }) {
  const { pricing, sales, support } = ctx.config.links;
  const contact = sales ?? support;
  return (
    <>
      <Title>Compare plans</Title>
      {pricing ? (
        <>
          <p>Current plans and prices are on the official pricing page.</p>
          <Out link={pricing} framed={ctx.framed} primary />
        </>
      ) : (
        <>
          <p>I can’t verify any published plans or prices yet, so I won’t quote one. The team can tell you what is available.</p>
          {contact && <Out link={contact} framed={ctx.framed} primary />}
        </>
      )}
    </>
  );
}

function Contact({ ctx }: { ctx: ViewContext }) {
  const { sales, support } = ctx.config.links;
  return (
    <>
      <Title>Contact the team</Title>
      <p>Live chat isn’t available here. These open your own email app, so you decide what to send.</p>
      <section className={`${s.block} ${s.stack}`}>
        <h4>Support</h4>
        {support ? (
          <Out link={support} framed={ctx.framed} primary />
        ) : (
          <p>No support contact can be confirmed right now. If you belong to a workspace, ask its administrator.</p>
        )}
      </section>
      <section className={`${s.block} ${s.stack}`}>
        <h4>Sales</h4>
        {sales ? <Out link={sales} framed={ctx.framed} primary /> : <p>There is no separate sales contact published yet.</p>}
      </section>
      <p className={s.warning}>Never include a password, verification code or private email content.</p>
    </>
  );
}

function Privacy({ ctx }: { ctx: ViewContext }) {
  const { privacy, support } = ctx.config.links;
  return (
    <>
      <Title>Your privacy in this chat</Title>
      <h4>What it can use</h4>
      <ul className={s.plain}>
        <li>Published Zoiko Mail guides and statements</li>
        <li>The words you search for, only to find a matching guide</li>
      </ul>
      <h4>What it cannot use</h4>
      <ul className={s.plain}>
        <li>Any mailbox, account or workspace, even if you are signed in</li>
        <li>Passwords or codes. Please never type them here</li>
      </ul>
      <p>
        These answers are published text, not written by AI. The chat does not save your searches, and what you see here
        disappears when you leave the page.
      </p>
      <div className={s.row}>
        <button type="button" className={s.button} onClick={() => ctx.go({ name: "clear" })}>
          End and clear this chat
        </button>
        {privacy && <Out link={privacy} framed={ctx.framed} />}
      </div>
      <h4>Requests about your data</h4>
      <p>To ask about data Zoiko Mail holds, or have it deleted, contact the team. Clearing this chat does not send a request.</p>
      {support && <Out link={support} framed={ctx.framed} />}
    </>
  );
}

function Clear({ ctx }: { ctx: ViewContext }) {
  return (
    <>
      <Title>End and clear this chat?</Title>
      <p>This removes your searches, results and display choices from this page. It is not a request to delete data held elsewhere.</p>
      <div className={s.row}>
        <button type="button" className={`${s.button} ${s.primary}`} onClick={ctx.clear}>
          End and clear
        </button>
        <button type="button" className={s.button} onClick={ctx.back}>
          Keep this chat
        </button>
      </div>
    </>
  );
}

function Settings({ ctx }: { ctx: ViewContext }) {
  const { prefs, setPrefs, config } = ctx;
  const option = (key: keyof Preferences, title: string, text: string) => (
    <label className={s.check}>
      <input type="checkbox" checked={prefs[key]} onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })} />
      <span>
        {title}
        <span className={s.muted} style={{ display: "block" }}>
          {text}
        </span>
      </span>
    </label>
  );
  return (
    <>
      <Title>Display and language</Title>
      <div>
        {option("reduceMotion", "Reduce motion", "Your device’s own setting is always respected.")}
        {option("roomy", "More space between lines", "Easier to follow for some readers.")}
        {option("quiet", "Pause announcements", "Stops screen reader updates. The text stays on screen.")}
      </div>
      <div className={s.field}>
        <label htmlFor="alet-language">Language</label>
        <select id="alet-language" defaultValue={config.defaultLocale}>
          {config.locales.map((l) => (
            <option key={l.tag} value={l.tag}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      <p className={s.muted}>Only reviewed languages are listed. These choices last until you leave the page.</p>
    </>
  );
}

export function CurrentView({ view, ctx }: { view: View; ctx: ViewContext }) {
  switch (view.name) {
    case "welcome":
      return <Welcome ctx={ctx} />;
    case "topics":
      return <Topics ctx={ctx} />;
    case "topic":
      return <TopicView ctx={ctx} id={view.id} label={view.label} />;
    case "results":
      return <Results ctx={ctx} query={view.query} />;
    case "guide":
      return <Guide ctx={ctx} id={view.key} />;
    case "start":
      return <Start ctx={ctx} />;
    case "plans":
      return <Plans ctx={ctx} />;
    case "trust":
      return <Trust ctx={ctx} />;
    case "contact":
      return <Contact ctx={ctx} />;
    case "privacy":
      return <Privacy ctx={ctx} />;
    case "clear":
      return <Clear ctx={ctx} />;
    case "settings":
      return <Settings ctx={ctx} />;
  }
}

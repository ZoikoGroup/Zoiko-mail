"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { aletApi, used, type AnswerRoute, type Article, type GuideSummary, type Topic } from "./api";
import { Conversation, RouteHint, Talk } from "./answer";
import { MovingGoal, MovingView, Plans, Problems, Status } from "./facts";
import { Rating, ReportForm, RequestForm } from "./forms";
import { AskTeam, Card, Choice, Fallback, GuideList, IncidentNote, Load, MainChoices, Next, Out, StepMarks, Title, date, dayOf, screenOn, stillCurrent, useKept, useQuiet, type PastChat, type Preferences, type View, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { looksLikeSecret } from "./secret-screen";
import { smallTalk } from "./small-talk";
import { t } from "./text";

/** Whether the browser asks for English at all. Read here, sent nowhere. */
const readsEnglish = () => navigator.languages.some((l) => l.toLowerCase().startsWith("en"));

function ChatList({ ctx, chats, labelledBy }: { ctx: ViewContext; chats: PastChat[]; labelledBy: string }) {
  return (
    <ul className={s.cards} aria-labelledby={labelledBy} data-chats>
      {chats.map((chat) => (
        <Card
          key={chat.id}
          title={chat.title}
          text={t.menu.time(dayOf(chat.at) === t.today ? new Date(chat.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : dayOf(chat.at), chat.questions)}
          onClick={() => ctx.openChat(chat.id)}
        />
      ))}
    </ul>
  );
}

function Menu({ ctx }: { ctx: ViewContext }) {
  const { chats, chatTitle } = ctx;
  return (
    <>
      <Title>{t.menu.open}</Title>
      <button type="button" className={`${s.button} ${s.primary}`} onClick={ctx.newChat}>
        {t.menu.new}
      </button>
      <h4 id="alet-history">{t.menu.history}</h4>
      {chatTitle && (
        <ul className={s.cards}>
          <Card over={t.menu.current} title={chatTitle} onClick={ctx.back} />
        </ul>
      )}
      {chats.length > 0 && <ChatList ctx={ctx} chats={chats} labelledBy="alet-history" />}
      {!chatTitle && chats.length === 0 && <p>{t.menu.none}</p>}
      <p className={s.strip}>{t.menu.note}</p>
      <h4>{t.menu.more}</h4>
      <div>
        <Next onClick={() => ctx.go({ name: "settings" })}>{t.display.title}</Next>
        <Next onClick={() => ctx.go({ name: "privacy" })}>{t.welcome.privacy}</Next>
        <Next onClick={() => ctx.go({ name: "clear" })}>{t.privacy.clear}</Next>
      </div>
    </>
  );
}

/** How many earlier conversations a new one shows; the menu has them all. */
const RECENT = 3;

function Welcome({ ctx }: { ctx: ViewContext }) {
  return (
    <>
      <div className={s.greeting}>
        <Title>{t.welcome.title(ctx.config.name.replace("™", ""))}</Title>
        <p>{t.welcome.text}</p>
        {ctx.config.aiAnswers && <p className={s.aiNote}>{ctx.writes ? t.welcome.aiApp : t.welcome.ai}</p>}
        <button type="button" className={s.link} onClick={() => ctx.go({ name: "privacy" })}>
          {t.welcome.privacy}
        </button>
        {!readsEnglish() && <p>{t.display.noLanguage}</p>}
      </div>
      <h4 id="alet-choices">{t.welcome.choices}</h4>
      <MainChoices ctx={ctx} labelledBy="alet-choices" />
      <div>
        {(["start", "problems", "status", "moving"] as const).filter((name) => screenOn(ctx, name)).map((name) => (
          <Next key={name} onClick={() => ctx.go({ name })}>
            {t.welcome[name]}
          </Next>
        ))}
      </div>
      {ctx.chats.length > 0 && (
        <>
          <h4 id="alet-earlier">{t.menu.earlier}</h4>
          <ChatList ctx={ctx} chats={ctx.chats.slice(0, RECENT)} labelledBy="alet-earlier" />
          {ctx.chats.length > RECENT && <Next onClick={() => ctx.go({ name: "menu" })}>{t.menu.all}</Next>}
        </>
      )}
    </>
  );
}

/** As many as the API takes. */
const MAX_WORDS = 200;

/** Searches the guides themselves. Without AI the box at the foot does this. */
function Find({ ctx }: { ctx: ViewContext }) {
  const [words, setWords] = useKept(ctx, "find", "");
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      role="search"
      aria-label={t.topics.search}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const query = words.replace(/\s+/g, " ").trim();
        const wrong = query.length < 2 ? t.composer.tooShort : looksLikeSecret(words) ? t.composer.secret : query.length > MAX_WORDS ? t.composer.tooLong(MAX_WORDS) : "";
        setProblem(wrong);
        if (wrong) input.current?.focus();
        else ctx.go({ name: "results", query });
      }}
    >
      <label htmlFor="alet-find" className={s.sr}>
        {t.topics.search}
      </label>
      <div className={s.find}>
        <input
          ref={input}
          id="alet-find"
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          dir="auto"
          placeholder={t.composer.placeholder}
          value={words}
          onChange={(e) => {
            setWords(e.target.value);
            setProblem("");
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? "alet-find-problem" : undefined}
        />
        {words && (
          <button
            type="button"
            className={s.icon}
            onClick={() => {
              setWords("");
              setProblem("");
              input.current?.focus();
            }}
            aria-label={t.topics.clear}
          >
            <X size={18} aria-hidden />
          </button>
        )}
        <button type="submit" className={s.send} aria-label={t.composer.submit}>
          <ArrowRight size={20} aria-hidden />
        </button>
      </div>
      {problem && (
        <p id="alet-find-problem" className={s.problem} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** The topics the design shows first, in its order. The rest are one press away. */
const FIRST_TOPICS = ["getting-started", "connections", "domains", "security", "troubleshooting", "features"];
const byDesign = (topics: Topic[]) => {
  const place = ({ id }: Topic) => (FIRST_TOPICS.includes(id) ? FIRST_TOPICS.indexOf(id) : FIRST_TOPICS.length);
  return [...topics].sort((a, b) => place(a) - place(b));
};

function Topics({ ctx }: { ctx: ViewContext }) {
  const [all, setAll] = useKept(ctx, "topics:all", false);
  return (
    <Load
      ctx={ctx}
      id="topics"
      waiting={t.topics.loading}
      load={(signal) => aletApi.topics(signal)}
      done={({ topics }) => (topics.length ? t.count.topics(topics.length) : t.topics.noneTitle)}
    >
      {({ topics }) =>
        topics.length ? (
          <>
            <Title>{t.topics.title}</Title>
            {ctx.config.aiAnswers && <Find ctx={ctx} />}
            <h4 className={s.eyebrow}>{t.topics.browse}</h4>
            <ul className={`${s.cards} ${s.tiles}`}>
              {byDesign(topics).slice(0, all ? undefined : FIRST_TOPICS.length).map((topic) => (
                <Card
                  key={topic.id}
                  title={topic.label}
                  text={topic.description}
                  onClick={() => ctx.go({ name: "topic", id: topic.id, label: topic.label })}
                />
              ))}
            </ul>
            {topics.length > FIRST_TOPICS.length && (
              <button type="button" className={s.button} aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? t.topics.fewer : t.topics.all(topics.length)}
              </button>
            )}
            <p className={s.strip}>{t.topics.note}</p>
            <Lost ctx={ctx} />
          </>
        ) : (
          <>
            <Title>{t.topics.noneTitle}</Title>
            <p>{t.topics.none}</p>
            <Fallback ctx={ctx} />
          </>
        )
      }
    </Load>
  );
}

/** The way on from a list that did not have it. */
function Lost({ ctx }: { ctx: ViewContext }) {
  return (
    <p className={s.muted}>
      {t.topics.lost}{" "}
      <button type="button" className={s.link} onClick={() => ctx.go({ name: "contact" })}>
        {t.contact.title}
      </button>
    </p>
  );
}

function TopicView({ ctx, id, label }: { ctx: ViewContext; id: string; label: string }) {
  return (
    <Load<{ guides: GuideSummary[] }>
      ctx={ctx}
      id={`topic:${id}`}
      keep
      recheck={async (kept, signal) => ({ guides: await stillCurrent(kept.guides, signal) })}
      waiting={t.topics.loadingGuides}
      load={(signal) => aletApi.topicGuides(id, signal)}
      done={({ guides }) => `${label}: ${t.count.guides(guides.length)}`}
    >
      {({ guides }) => (
        <>
          <Title>{label}</Title>
          {guides.length ? (
            <>
              <GuideList guides={guides} ctx={ctx} />
              <p className={s.muted}>{t.topics.private}</p>
              <Lost ctx={ctx} />
            </>
          ) : (
            <NoMatch ctx={ctx} />
          )}
        </>
      )}
    </Load>
  );
}

function NoMatch({ ctx, question, widen }: { ctx: ViewContext; question?: string; /** Looks in every topic, when only one was searched. */ widen?: () => void }) {
  return (
    <>
      <p>{t.results.noneText}</p>
      <div className={s.row}>
        {widen && (
          <button type="button" className={`${s.button} ${s.primary}`} onClick={widen}>
            {t.results.everywhere}
          </button>
        )}
        <button type="button" className={`${s.button} ${widen ? "" : s.primary}`} onClick={() => ctx.go({ name: "topics" })}>
          {t.browse}
        </button>
        <AskTeam ctx={ctx} message={question} label={question ? t.answer.team : undefined} />
      </div>
      <Fallback ctx={ctx} />
    </>
  );
}

function Results({ ctx, query }: { ctx: ViewContext; query: string }) {
  const [topic, setTopic] = useKept(ctx, `results-topic:${query}`, "");
  const [found, setFound] = useKept(ctx, `results-found:${query}`, false);
  const talk = smallTalk(query);
  if (talk) return <Talk ctx={ctx} talk={talk} />;
  return (
    <>
      <Title>
        {t.results.title} “<bdi>{query}</bdi>”
      </Title>
      {(found || topic) && ctx.config.topics.length > 1 && (
        <Choice id="alet-topic" label={t.results.topic} value={topic} onChange={setTopic} options={ctx.config.topics} empty={t.results.allTopics} />
      )}
      <ResultList key={topic} ctx={ctx} query={query} topic={topic} onFound={() => setFound(true)} widen={topic ? () => setTopic("") : undefined} />
    </>
  );
}

function ResultList({ ctx, query, topic, onFound, widen }: { ctx: ViewContext; query: string; topic: string; onFound: () => void; widen?: () => void }) {
  type Found = { guides: GuideSummary[]; page: number; hasMore: boolean; corrected: string | null; route: AnswerRoute | null; incident: boolean };
  const id = `results:${query}:${topic}`;
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const loadMore = async (now: Found) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const next = await aletApi.search(now.corrected ?? query, now.page + 1, topic);
      const seen = new Set(now.guides.map((g) => g.key));
      const found = {
        ...now,
        guides: [...now.guides, ...next.results.filter((g) => !seen.has(g.key))],
        page: now.page + 1,
        hasMore: next.hasMore,
      };
      ctx.saved.set(id, found);
      setMore(found);
      ctx.announce(t.count.shown(found.guides.length));
      // The button goes with the last page, so the first new guide takes over.
      if (!found.hasMore) requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("li button")[now.guides.length]?.focus());
    } catch {
      setFailed(true);
      ctx.announce(t.results.moreFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Load<Found>
      ctx={ctx}
      id={id}
      keep
      recheck={async (kept, signal) => ({ ...kept, guides: await stillCurrent(kept.guides, signal) })}
      waiting={t.results.loading}
      otherwise={
        <button type="button" className={s.button} onClick={() => ctx.go({ name: "topics" })}>
          {t.browse}
        </button>
      }
      load={async (signal) => {
        const first = await aletApi.search(query, 1, topic, signal);
        if (first.results.length) onFound();
        else used("search_none");
        return { guides: first.results, page: 1, hasMore: first.hasMore, corrected: first.corrected ?? null, route: first.route ?? null, incident: first.incident ?? false };
      }}
      done={({ guides }) => (guides.length ? t.count.matches(guides.length) : t.results.none)
      }
    >
      {(first) => {
        const found = more ?? first;
        return (
          <>
            {found.incident && <IncidentNote ctx={ctx} />}
            {found.route && <RouteHint ctx={ctx} route={found.route} />}
            {found.corrected && <p>{t.results.corrected(found.corrected)}</p>}
            {found.guides.length ? (
              <>
                <p>{found.guides.length === 1 ? t.results.one : t.results.many}</p>
                <div ref={list}>
                  <GuideList guides={found.guides} ctx={ctx} />
                </div>
                {found.hasMore && (
                  <button type="button" className={s.button} onClick={() => void loadMore(found)} aria-disabled={busy}>
                    {busy ? t.results.loadingMore : t.results.more}
                  </button>
                )}
                {failed && <p className={s.problem}>{t.results.moreFailed}</p>}
                <p className={s.muted}>{t.topics.private}</p>
                <Lost ctx={ctx} />
              </>
            ) : (
              <NoMatch ctx={ctx} question={query} widen={widen} />
            )}
          </>
        );
      }}
    </Load>
  );
}

function Source({ article }: { article: Article }) {
  return (
    <p className={s.source}>
      {t.guide.source(article.publishedAt && date(article.publishedAt), article.version)}{" "}
      {article.reviewedAt ? t.guide.reviewed(date(article.reviewedAt)) : <strong>{t.guide.unreviewed}</strong>} {t.guide.language}
    </p>
  );
}

function Body({ article, ctx, marks, doubt }: { article: Article; ctx: ViewContext; marks?: boolean; /** Not confirmed just now, so its buttons are put away. */ doubt?: boolean }) {
  // No sign-in button where there is no sign-in to offer.
  const links = doubt ? [] : article.links.filter((link) => link.key !== "sign_in" || ctx.config.links.signIn);
  return (
    <>
      {article.warning && (
        <p className={s.warning}>
          <strong>{t.important}</strong>
          {article.warning}
        </p>
      )}
      {article.background.length > 0 && (
        <>
          <div className={`${s.tinted} ${s.stack}`}>
            <h4 className={s.eyebrow}>{t.guide.general}</h4>
            {article.background.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
          <h4 className={s.eyebrow}>{t.guide.product}</h4>
        </>
      )}
      {article.paragraphs.map((p) => (
        <p key={p}>{p}</p>
      ))}
      {article.steps.length > 0 && <h4 className={s.eyebrow}>{marks ? t.steps.checks : t.steps.title}</h4>}
      {article.steps.length > 0 && marks && <StepMarks ctx={ctx} id={`${article.key}@${article.version}`} steps={article.steps} />}
      {article.steps.length > 0 && !marks && (
        <ol className={s.steps}>
          {article.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {links.length > 0 && (
        <div className={s.row}>
          {links.map((link) => (
            <Out key={link.key} link={link} primary />
          ))}
        </div>
      )}
    </>
  );
}

function Guide({ ctx, id, marks, problem }: { ctx: ViewContext; id: string; marks?: boolean; problem?: string }) {
  return (
    // Not kept: a guide is asked for again each time, so one withdrawn while
    // the chat is open is never shown from memory.
    <Load ctx={ctx} id={`guide:${id}`} onReturn="keep" waiting={t.guide.loading} load={(signal) => aletApi.article(id, signal)} done={(a) => t.guide.opened(a.title)}>
      {(article, doubt) => (
        <>
          <TopicPath ctx={ctx} topic={article.topic} />
          <Title>{article.title}</Title>
          {article.incident && <IncidentNote ctx={ctx} />}
          {marks && <p className={s.strip}>{t.problems.only}</p>}
          {problem && <AboutProblem ctx={ctx} problem={problem} />}
          {problem && problem !== "authentication" && <ProviderCheck ctx={ctx} problem={problem} />}
          {article.notConfirmed && <p className={s.warning} data-not-confirmed>{t.guide.notConfirmed}</p>}
          {article.setupOff && <p className={s.warning}>{t.guide.setupOff}</p>}
          <Body article={article} ctx={ctx} marks={marks} doubt={doubt} />
          {marks && <Outcome ctx={ctx} problem={problem} />}
          <div className={s.row}>
            {ctx.config.aiAnswers && (
              <button type="button" className={s.button} onClick={() => ctx.askAbout({ key: article.key, version: article.version, title: article.title })}>
                {t.guide.ask}
              </button>
            )}
            {!marks && <AskTeam ctx={ctx} message={t.guide.teamMessage(article.title)} label={t.guide.team} />}
            {problem && (
              <button type="button" className={s.button} onClick={() => ctx.go({ name: "problems" })}>
                {t.problems.another}
              </button>
            )}
          </div>
          <Source article={article} />
          <Rating ctx={ctx} subject={{ type: "guide", key: article.key, version: article.version }} />
        </>
      )}
    </Load>
  );
}

function TopicPath({ ctx, topic }: { ctx: ViewContext; topic: string }) {
  const label = ctx.config.topics.find((x) => x.id === topic)?.label;
  if (!label) return null;
  return (
    <button type="button" className={s.path} onClick={() => ctx.go({ name: "topic", id: topic, label })}>
      {label}
    </button>
  );
}

/** Names the problem, and asks the one thing that tells two causes apart. */
function AboutProblem({ ctx, problem }: { ctx: ViewContext; problem: string }) {
  const title = useQuiet((signal) => aletApi.problems(signal))?.routes.find((r) => r.id === problem)?.title;
  const [chosen, setChosen] = useKept(ctx, `problem:${problem}`, "");
  const asked = t.problems.ask[problem];
  const text = asked?.options.find((o) => o.label === chosen)?.text;
  return (
    <>
      {title && <p data-problem-title>{t.problems.yours(title)}</p>}
      {asked && (
        <div className={`${s.block} ${s.stack}`} data-problem-question>
          <Choice
            id="alet-problem-question"
            label={asked.label}
            value={chosen}
            onChange={(next) => {
              setChosen(next);
              const now = asked.options.find((o) => o.label === next);
              if (now) ctx.announce(now.text);
            }}
            options={asked.options.map((o) => ({ id: o.label, label: o.label }))}
            empty={t.problems.notSure}
          />
          {text && <p>{text}</p>}
        </div>
      )}
    </>
  );
}

/** Choices beside the providers: the mailbox is our own, or nobody knows. */
const HERE = "here";
const UNSURE = "unsure";

/** What is published for the visitor's provider. The steps show either way. */
function ProviderCheck({ ctx, problem }: { ctx: ViewContext; problem: string }) {
  const [provider, setProvider] = useKept(ctx, "moving:provider", "");
  const [other, setOther] = useState("");
  const providers = useQuiet((signal) => aletApi.problems(signal))?.providers;
  if (!providers) return null;
  const chosen = providers.find((p) => p.provider === provider);
  return (
    <div className={`${s.block} ${s.stack}`} data-provider-check>
      <Choice
        id="alet-problem-provider"
        label={problem === "sending" ? t.problems.providerSend : problem === "receiving" ? t.problems.providerReceive : t.problems.provider}
        value={other || provider}
        onChange={(next) => {
          const own = next === HERE || next === UNSURE;
          setOther(own ? next : "");
          // Kept for the other screens only when it is a provider.
          setProvider(own ? "" : next);
          if (own) ctx.announce(next === HERE ? t.problems.hereText : t.problems.notSureText);
          const now = providers.find((p) => p.provider === next);
          if (now) ctx.announce(now.state === "NOT_VERIFIED" ? t.problems.providerNone : t.moving.states[now.state]);
        }}
        options={[...(problem === "connecting" ? [] : [{ id: HERE, label: t.problems.here }]), ...providers.map((p) => ({ id: p.provider, label: p.label ?? p.provider })), { id: UNSURE, label: t.problems.notSure }]}
        empty={t.moving.chooseProvider}
      />
      {other && <p>{other === HERE ? t.problems.hereText : t.problems.notSureText}</p>}
      {chosen && (
        <>
          <p>{chosen.state === "NOT_VERIFIED" ? t.problems.providerNone : t.moving.states[chosen.state]}</p>
          {chosen.caveats.map((c) => (
            <p key={c}>{c}</p>
          ))}
        </>
      )}
      {screenOn(ctx, "moving") && (
        <button type="button" className={s.link} onClick={() => ctx.go({ name: "goal", id: "connect" })}>
          {t.problems.setup}
        </button>
      )}
    </div>
  );
}

const CATEGORY: Record<string, string> = { sending: "sending-receiving", receiving: "sending-receiving", connecting: "connecting", authentication: "connecting" };

/** What the visitor says about the result. It is not recorded as a repair. */
function Outcome({ ctx, problem }: { ctx: ViewContext; problem?: string }) {
  const [solved, setSolved] = useState<boolean | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  // The buttons go, so focus moves to what replaces them, which is then read.
  useEffect(() => {
    if (solved) said.current?.focus();
  }, [solved]);
  return (
    <div className={`${s.block} ${s.stack}`}>
      <h4>{t.problems.outcome}</h4>
      {solved === null ? (
        <div className={s.row}>
          <button type="button" className={s.button} onClick={() => { used("problem_solved"); setSolved(true); }}>
            {t.problems.yes}
          </button>
          <span onClickCapture={() => used("problem_escalated")}>
            <AskTeam ctx={ctx} category={problem && CATEGORY[problem]} label={t.problems.no} />
          </span>
        </div>
      ) : (
        <p ref={said} tabIndex={-1} className={s.load}>
          {t.problems.solved}
        </p>
      )}
    </div>
  );
}

function Start({ ctx }: { ctx: ViewContext }) {
  return (
    <Load ctx={ctx} id="start" onReturn="keep" waiting={t.start.loading} load={(signal) => aletApi.onboarding(signal)} done={() => t.start.ready}>
      {({ routes }) => (
        <>
          <Title>{t.start.title}</Title>
          <p className={s.muted}>{t.start.text}</p>
          <ul className={s.cards}>
            {routes.map((r, i) => (
              <Card key={r.id} number={i + 1} title={r.title} text={r.description} note={r.action ? undefined : t.start.notNow} onClick={() => ctx.go({ name: "route", id: r.id })} />
            ))}
          </ul>
          <p className={s.strip}>{t.start.only}</p>
        </>
      )}
    </Load>
  );
}

/** One way to get started: what it takes, then the secure page for it. */
function RouteView({ ctx, id }: { ctx: ViewContext; id: string }) {
  return (
    <Load ctx={ctx} id={`route:${id}`} onReturn="keep" waiting={t.start.loading} load={(signal) => aletApi.onboarding(signal)} done={({ routes }) => routes.find((r) => r.id === id)?.title ?? t.start.ready}>
      {({ routes }, doubt) => {
        const found = routes.find((x) => x.id === id);
        // Not confirmed just now: it may have been switched off.
        const r = found && doubt ? { ...found, action: null } : found;
        if (!r) return <NoMatch ctx={ctx} />;
        return (
          <section className={s.stack} data-route={r.id}>
            <Title>{r.title}</Title>
            <div className={s.tinted}>
              <p>{r.description}</p>
              {!r.action && (
                <p className={s.muted}>
                  {t.start.unavailable}
                  {r.guideKey ? ` ${t.start.canRead}` : ""}
                </p>
              )}
            </div>
            {r.guideKey && <Before ctx={ctx} guide={r.guideKey} />}
            {r.action && <Out link={r.action} primary />}
            <div className={s.row}>
              {r.guideKey && (
                <button type="button" className={`${s.button} ${r.action ? "" : s.primary}`} onClick={() => ctx.go({ name: "guide", key: r.guideKey! })}>
                  {t.start.read}
                  <span className={s.sr}>: {r.title}</span>
                </button>
              )}
              {r.id === "connect_email" && screenOn(ctx, "moving") && (
                <button type="button" className={s.button} onClick={() => ctx.go({ name: "goal", id: "connect" })}>
                  {t.start.providers}
                </button>
              )}
              {!r.action && <AskTeam ctx={ctx} />}
            </div>
            {r.action && <p className={s.muted}>{t.start.leaving}</p>}
            <p className={s.warning}>{t.start.never}</p>
          </section>
        );
      }}
    </Load>
  );
}

/** The published steps, if they can be had; the full guide is a press away. */
function Before({ ctx, guide }: { ctx: ViewContext; guide: string }) {
  const article = useQuiet((signal) => aletApi.article(guide, signal));
  const steps = article?.steps ?? [];
  if (!article || steps.length === 0) return null;
  return (
    <>
      <h4 className={s.eyebrow}>{t.start.before}</h4>
      <ol className={s.steps}>
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {article.warning && (
        <p className={s.warning}>
          <strong>{t.important}</strong>
          {article.warning}
        </p>
      )}
      <Source article={article} />
      <Rating ctx={ctx} subject={{ type: "guide", key: article.key, version: article.version }} />
    </>
  );
}

/** Takes a visitor who followed a source to that exact statement. */
function useGoTo(key: string | undefined) {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!key) return;
    target.current?.scrollIntoView({ block: "start" });
    target.current?.focus({ preventScroll: true });
  }, [key]);
  return target;
}

function Statement({ ctx, claim: c, target }: { ctx: ViewContext; claim: Article; target: boolean }) {
  const box = useGoTo(target ? c.key : undefined);
  const standing = c.standing ?? "CONFIRMED";
  return (
    <div ref={box} tabIndex={-1} className={`${s.stack} ${s.load}`} data-claim={c.key}>
      <p>
        <strong>{c.title}</strong>
      </p>
      <p className={s.muted}>
        {t.trust.standing[standing]}
        {c.appliesTo && ` ${t.trust.applies(c.appliesTo)}`}
      </p>
      <Body article={c} ctx={ctx} />
      {standing === "RESTRICTED" && <FormButton ctx={ctx} kind="SECURITY" />}
      <Source article={c} />
      <Rating ctx={ctx} subject={{ type: "guide", key: c.key, version: c.version }} />
    </div>
  );
}

function Trust({ ctx, go, topicId }: { ctx: ViewContext; go?: string; topicId?: string }) {
  const { privacy, support } = ctx.config.links;
  const [picked, setPicked] = useState(topicId);
  return (
    <Load ctx={ctx} id="trust" onReturn="keep" waiting={t.trust.loading} load={(signal) => aletApi.claims(signal)} done={() => t.trust.ready}>
      {({ topics }) => {
        const topic = topics.find((x) => (picked ? x.id === picked : x.claims.some((c) => c.key === go))) ?? topics[0];
        return (
          <>
            <Title>{t.trust.title}</Title>
            <p>{t.trust.text}</p>
            <h4 className={s.eyebrow} id="alet-security-topic">
              {t.trust.choose}
            </h4>
            <div className={s.chips} role="group" aria-labelledby="alet-security-topic">
              {topics.map((x) => (
                <button key={x.id} type="button" className={s.toggle} aria-pressed={x === topic} onClick={() => { setPicked(x.id); ctx.announce(`${x.label}: ${t.trust.status[x.status]}`); }}>
                  {x.label}
                </button>
              ))}
            </div>
            {topic && (
              <section key={topic.id} className={`${s.block} ${s.stack}`} data-claim-topic={topic.id}>
                <h4>{topic.label}</h4>
                {topic.claims.length === 0 ? (
                  <p>{topic.status === "WITHDRAWN" ? t.trust.withdrawn : t.trust.unverified}</p>
                ) : (
                  topic.claims.map((c) => (
                    <Statement key={c.key} ctx={ctx} claim={c} target={c.key === go} />
                  ))
                )}
              </section>
            )}
            <section className={`${s.tinted} ${s.stack}`}>
              <h4>{t.trust.evidenceTitle}</h4>
              <p>{t.trust.evidence}</p>
              <p className={s.muted}>{t.trust.limits}</p>
              <div className={s.row}>
                <FormButton ctx={ctx} kind="SECURITY" category={topic?.id} />
                {support && <Out link={support} primary={!ctx.config.forms.some((f) => f.kind === "SECURITY")} />}
                {privacy && <Out link={privacy} />}
              </div>
            </section>
          </>
        );
      }}
    </Load>
  );
}

/** Opens a form, where there is a team to answer it. */
function FormButton({ ctx, kind, category }: { ctx: ViewContext; kind: string; /** Chosen already, where the form has the same one. */ category?: string }) {
  const form = ctx.config.forms.find((f) => f.kind === kind);
  if (!form) return null;
  return (
    <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "request", kind, category: form.categories.some((c) => c.id === category) ? category : undefined })} data-form={kind}>
      {form.title}
    </button>
  );
}

function Contact({ ctx }: { ctx: ViewContext }) {
  const { sales, support, contactPage } = ctx.config.links;
  const hasForm = (kind: string) => ctx.config.forms.some((f) => f.kind === kind);
  const emails = [hasForm("SUPPORT") && support, hasForm("SALES") && sales].filter((x) => !!x);
  return (
    <>
      <Title>{t.contact.title}</Title>
      <p>{ctx.config.forms.length ? t.contact.textForms : t.contact.text}</p>
      <h4 className={s.eyebrow} id="alet-teams">
        {t.contact.next}
      </h4>
      <ul className={s.cards} aria-labelledby="alet-teams">
        {hasForm("SUPPORT") ? (
          <Card {...t.contact.support} onClick={() => ctx.go({ name: "request", kind: "SUPPORT" })} />
        ) : (
          support && (
            <li>
              <Out link={support} card={t.contact.support.title} />
            </li>
          )
        )}
        <Card {...t.contact.sales} onClick={() => ctx.go({ name: "sales" })} />
        <Card {...t.contact.browse} onClick={() => ctx.go({ name: "topics" })} />
      </ul>
      {!support && !hasForm("SUPPORT") && <p>{t.contact.noSupport}</p>}
      <div className={s.strip}>
        <p>{t.contact.live}</p>
        <p className={s.muted}>{t.contact.noTime}</p>
      </div>
      {emails.length > 0 && (
        <>
          <p className={s.muted}>{t.contact.email}</p>
          <div className={s.row}>
            {emails.map((link) => (
              <Out key={link.key} link={link} />
            ))}
          </div>
        </>
      )}
      {contactPage && <Out link={contactPage} />}
      <p className={s.muted}>{t.contact.warning}</p>
    </>
  );
}

/** Sales choices. Nothing here asks for or saves anything about the visitor. */
function Sales({ ctx }: { ctx: ViewContext }) {
  const { sales, product } = ctx.config.links;
  const hasForm = ctx.config.forms.some((f) => f.kind === "SALES");
  const features = ctx.config.topics.find((topic) => topic.id === "features");
  return (
    <>
      <Title>{t.sales.title}</Title>
      <p>{t.sales.text}</p>
      <h4 className={s.eyebrow} id="alet-sales">
        {t.sales.next}
      </h4>
      <ul className={s.cards} aria-labelledby="alet-sales">
        {screenOn(ctx, "plans") && <Card {...t.sales.plans} onClick={() => ctx.go({ name: "plans" })} />}
        <Card {...t.sales.works} onClick={() => ctx.go(features ? { name: "topic", id: features.id, label: features.label } : { name: "topics" })} />
        {hasForm ? (
          <Card {...t.sales.demo} onClick={() => ctx.go({ name: "request", kind: "SALES", category: "demo" })} />
        ) : (
          sales && (
            <li>
              <Out link={sales} card={t.sales.demo.title} />
            </li>
          )
        )}
        {screenOn(ctx, "moving") && <Card {...t.sales.moving} onClick={() => ctx.go({ name: "moving" })} />}
      </ul>
      {hasForm && <Next onClick={() => ctx.go({ name: "request", kind: "SALES", category: "sales-question" })}>{t.sales.other}</Next>}
      {!sales && !hasForm && <p className={s.muted}>{t.contact.noSales}</p>}
      {product && <Out link={product} />}
      <p className={s.strip}>{t.sales.note}</p>
    </>
  );
}

/** Straight to the way back in, with nothing to load first. */
function Security({ ctx }: { ctx: ViewContext }) {
  const { signIn, abuse } = ctx.config.links;
  const guide = useQuiet((signal) => aletApi.problems(signal))?.phishingGuideKey;
  return (
    <>
      <Title>{t.security.title}</Title>
      <p>{t.security.text}</p>
      {signIn && <Out link={signIn} primary />}
      <ol className={s.steps}>
        {(ctx.inApp ? t.security.stepsApp : t.security.steps).map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p>{t.security.cannot}</p>
      <AskTeam ctx={ctx} category="sign-in" />
      <Fallback ctx={ctx} />
      {abuse && <Out link={abuse} />}
      <p className={s.warning}>{t.security.warning}</p>
      {guide && (
        <button type="button" className={s.button} onClick={() => ctx.go({ name: "guide", key: guide })}>
          {t.security.guide}
        </button>
      )}
    </>
  );
}

function Privacy({ ctx }: { ctx: ViewContext }) {
  const { privacy, privacyContact } = ctx.config.links;
  const support = privacyContact ?? ctx.config.links.support;
  const published = useQuiet((signal) => aletApi.claims(signal))?.topics.find((topic) => topic.id === "privacy")?.claims ?? [];
  const { config } = ctx;
  const sends = config.feedback || config.forms.length > 0;
  return (
    <>
      <Title>{config.aiAnswers ? t.privacy.titleAi : t.privacy.title}</Title>
      {config.aiAnswers && <p>{t.privacy.intro(config.name.replace("™", ""))}</p>}
      <div className={`${s.block} ${s.stack}`}>
        <h4 className={s.eyebrow}>{t.privacy.access}</h4>
        <ul className={s.can}>
          <li>{t.privacy.can}</li>
        </ul>
        <ul className={s.cannot}>
          <li>{t.privacy.cannot}</li>
        </ul>
      </div>
      <div className={`${s.tinted} ${s.stack}`}>
        <h4 className={s.eyebrow}>{t.privacy.before}</h4>
        <p>
          {t.privacy.beforeText} {config.aiAnswers && t.privacy.beforeAi}
        </p>
      </div>
      {/* The full account of it, one press away as the design has it. */}
      <details className={s.more}>
        <summary>{t.privacy.how}</summary>
        <div className={s.stack}>
          <h4 className={s.eyebrow}>{t.privacy.uses}</h4>
          <ul className={s.can}>
            {[...t.privacy.usesList, ...(config.aiAnswers ? [ctx.writes ? t.privacy.usesAiApp : t.privacy.usesAi] : []), ...(config.voice ? [`${t.privacy.usesVoice}${config.clearVoice ? "" : `. ${t.voice.browserReads.replace(/\.$/, "")}`}`] : []), ...(sends ? [t.privacy.usesForms] : []), ...(config.counts ? [t.privacy.usesCounts] : [])].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h4 className={s.eyebrow}>{t.privacy.never}</h4>
          <ul className={s.cannot}>
            {t.privacy.neverList.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>
            {ctx.writes ? t.privacy.withAiApp : config.aiAnswers ? t.privacy.withAi : t.privacy.noAi} {t.privacy.storage}
          </p>
          {ctx.config.sessions && <p>{t.privacy.session}</p>}
        </div>
      </details>
      <h4 id="alet-manage">{t.privacy.manage}</h4>
      <p className={s.muted}>{t.privacy.manageText}</p>
      <ul className={s.cards} aria-labelledby="alet-manage">
        <Card title={t.privacy.clear} text={t.privacy.clearText} onClick={() => ctx.go({ name: "clear" })} />
      </ul>
      <section className={`${s.block} ${s.stack}`}>
        <h4>{t.privacy.requests}</h4>
        <p className={s.muted}>{t.privacy.requestsText}</p>
        <div className={s.row}>
          <FormButton ctx={ctx} kind="PRIVACY" />
          {support && <Out link={support} />}
        </div>
      </section>
      <p className={s.muted}>
        {t.privacy.policy} {config.noticeVersion && t.privacy.notice(config.noticeVersion, config.noticeDate ? date(`${config.noticeDate}T12:00:00`) : null)}
      </p>
      <div className={s.row}>
        <button type="button" className={`${s.button} ${s.primary}`} onClick={ctx.back}>
          {t.privacy.back}
        </button>
        {privacy && <Out link={privacy} />}
      </div>
      {published.length > 0 && (
        <section className={`${s.block} ${s.stack}`} data-published-privacy>
          <h4>{t.privacy.published}</h4>
          {published.map((c) => (
            <div key={c.key} className={s.stack}>
              <p>
                <strong>{c.title}</strong>
              </p>
              <Body article={{ ...c, links: [] }} ctx={ctx} />
              <Source article={c} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function Clear({ ctx }: { ctx: ViewContext }) {
  return (
    <>
      <Title>{t.clear.title}</Title>
      <p>{t.clear.text}</p>
      <div className={s.row}>
        <button type="button" className={`${s.button} ${s.primary}`} onClick={ctx.clear}>
          {t.clear.confirm}
        </button>
        <button type="button" className={s.button} onClick={ctx.back}>
          {t.clear.keep}
        </button>
      </div>
    </>
  );
}

function Settings({ ctx }: { ctx: ViewContext }) {
  const { prefs, setPrefs, config } = ctx;
  const option = (key: keyof Preferences, { title, text }: { title: string; text: string }) => (
    <label className={s.switch}>
      <input type="checkbox" checked={prefs[key]} onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })} />
      <span>
        <strong>{title}</strong>{" "}
        <span className={s.muted} style={{ display: "block" }}>
          {text}
        </span>
      </span>
    </label>
  );
  return (
    <>
      <Title>{t.display.title}</Title>
      <div className={s.cards}>
        {option("large", t.display.large)}
        {option("reduceMotion", t.display.motion)}
        {option("quiet", t.display.quiet)}
        {option("roomy", t.display.roomy)}
      </div>
      <div className={s.field}>
        <label htmlFor="alet-language">{t.display.language}</label>
        <select id="alet-language" defaultValue={config.defaultLocale}>
          {config.locales.map((l) => (
            <option key={l.tag} value={l.tag}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      {!readsEnglish() && <p>{t.display.noLanguage}</p>}
      <p className={s.strip}>{t.display.note}</p>
    </>
  );
}

export function CurrentView({ view, ctx }: { view: View; ctx: ViewContext }) {
  // The first time, this file arrives after the panel has opened.
  const { restore } = ctx;
  useEffect(() => restore(), [restore]);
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
      return <Guide ctx={ctx} id={view.key} marks={view.marks} problem={view.problem} />;
    case "answer":
      return <Conversation ctx={ctx} />;
    case "security":
      return <Security ctx={ctx} />;
    case "problems":
      return <Problems ctx={ctx} />;
    case "status":
      return <Status ctx={ctx} />;
    case "moving":
      return <MovingView ctx={ctx} />;
    case "goal":
      return <MovingGoal ctx={ctx} id={view.id} />;
    case "request":
      return <RequestForm ctx={ctx} view={view} />;
    case "report":
      return <ReportForm ctx={ctx} subject={view.subject} excerpt={view.excerpt} />;
    case "start":
      return <Start ctx={ctx} />;
    case "route":
      return <RouteView ctx={ctx} id={view.id} />;
    case "plans":
      return <Plans ctx={ctx} />;
    case "trust":
      return <Trust ctx={ctx} go={view.key} topicId={view.topic} />;
    case "contact":
      return <Contact ctx={ctx} />;
    case "sales":
      return <Sales ctx={ctx} />;
    case "privacy":
      return <Privacy ctx={ctx} />;
    case "clear":
      return <Clear ctx={ctx} />;
    case "menu":
      return <Menu ctx={ctx} />;
    case "settings":
      return <Settings ctx={ctx} />;
  }
}

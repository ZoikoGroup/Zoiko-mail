"use client";

import { Fragment, useEffect, useState } from "react";
import { AletError, aletApi, used, type Answer, type AletErrorKind, type AnswerRoute, type GuideSummary } from "./api";
import { AppAnswer, Lines, linesFound, linesOf, WritingNote, writingText } from "./app-answer";
import { claimTopicIn, goalIn, notEnglish, providerIn } from "./asked-about";
import { LiveStatus } from "./facts";
import { Rating } from "./forms";
import { guideReply, type GuideReply } from "./guide-reply";
import { AskTeam, Card, GuideList, IncidentNote, Load, MainChoices, Next, Out, Title, date, dayOf, screenOn, stillCurrent, useQuiet, withSession, type Turn, type View, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { smallTalk, type SmallTalk } from "./small-talk";
import { t } from "./text";
import { ReadAloud, canPlay, canSpeak } from "./voice";

const ROUTE_VIEW: Record<AnswerRoute, View> = {
  security: { name: "security" },
  trust: { name: "trust" },
  moving: { name: "moving" },
  start: { name: "start" },
  plans: { name: "plans" },
  status: { name: "status" },
  contact: { name: "contact" },
  privacy: { name: "privacy" },
  account: { name: "problems" },
  sales: { name: "sales" },
};

/** What the published record says about the topic a question names. */
function TrustRecord({ ctx, question }: { ctx: ViewContext; question: string }) {
  const id = claimTopicIn(question);
  const topic = useQuiet((signal) => aletApi.claims(signal))?.topics.find((x) => x.id === id);
  if (!topic) return null;
  return (
    <div className={`${s.block} ${s.stack}`} data-trust-record={topic.status}>
      <p>{t.answer.trustTopic[topic.status](topic.label)}</p>
      <div className={s.row}>
        <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "trust", topic: topic.id })}>
          {t.answer.trustOpen(topic.label)}
        </button>
        {topic.status !== "PUBLISHED" && ctx.config.forms.some((f) => f.kind === "SECURITY") && (
          <button type="button" className={s.button} onClick={() => ctx.go({ name: "request", kind: "SECURITY" })}>
            {ctx.config.forms.find((f) => f.kind === "SECURITY")!.title}
          </button>
        )}
      </div>
    </div>
  );
}

/** The same for a question about connecting, moving or hosting email. */
function MovingRecord({ ctx, question }: { ctx: ViewContext; question: string }) {
  const provider = providerIn(question);
  const data = useQuiet((signal) => aletApi.moving(signal));
  const goal = data?.goals.find((g) => g.id === goalIn(question));
  if (!data || !goal) return null;
  const from = data.providers.find((p) => p.id === provider);
  const state = goal.support.find((x) => x.provider === provider)?.state ?? "NOT_VERIFIED";
  return (
    <div className={`${s.block} ${s.stack}`} data-moving-record={from ? state : ""}>
      <p>{t.answer.movingCannot}</p>
      {from && <p>{t.answer.movingRecord(goal.title, from.label, t.moving.states[state].slice(2))}</p>}
      <button
        type="button"
        className={`${s.button} ${s.primary}`}
        onClick={() => {
          if (from) ctx.saved.set("moving:provider", from.id);
          ctx.go({ name: "goal", id: goal.id });
        }}
      >
        {t.answer.movingOpen(goal.title)}
      </button>
    </div>
  );
}

/** What can be shown at once for a question that has its own screen. */
function RouteRecord({ ctx, route, question }: { ctx: ViewContext; route: AnswerRoute; question: string }) {
  if (route === "status" && screenOn(ctx, "status")) return <LiveStatus />;
  if (route === "trust") return <TrustRecord ctx={ctx} question={question} />;
  if (route === "moving" && screenOn(ctx, "moving")) return <MovingRecord ctx={ctx} question={question} />;
  return null;
}

/** How often answers on screen are checked against what is still published. */
const RECHECK_MS = 3 * 60_000;
/** Goes up every so often, and when somebody comes back to the page. */
function useTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const go = () => document.visibilityState === "visible" && setTick((n) => n + 1);
    const timer = setInterval(go, RECHECK_MS);
    document.addEventListener("visibilitychange", go);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", go);
    };
  }, []);
  return tick;
}

/** Beside a question without an answer. Nothing where the server did get it. */
const DELIVERY: Partial<Record<AletErrorKind, string>> = {
  OFFLINE: t.answer.notSent, SENSITIVE: t.answer.notSent, RATE_LIMITED: t.answer.notSent, INVALID: t.answer.notSent,
  LOST: t.answer.notConfirmed, SLOW: t.answer.notConfirmed, OUTAGE: t.answer.notConfirmed,
};

const EVENT: Record<Shown["type"], string> = { ANSWER: "answer_grounded", FOUND: "answer_guide", UNVERIFIED: "answer_unverified", CLARIFY: "answer_clarify", ROUTE: "answer_screen", HELP: "answer_other", TALK: "answer_other" };

/** Where a question with its own screen goes. One that is off goes to people. */
function RouteAction({ ctx, route, primary }: { ctx: ViewContext; route: AnswerRoute; primary?: boolean }) {
  const view = ROUTE_VIEW[route];
  const on = screenOn(ctx, view.name);
  return (
    <button type="button" className={`${s.button} ${primary ? s.primary : ""}`} onClick={() => ctx.go(on ? view : { name: "contact" })}>
      {on ? t.answer.route[route].action : t.contact.title}
    </button>
  );
}

/** What is said about a question that has one fixed place to go. */
const routeText = (ctx: ViewContext, route: AnswerRoute) => (ctx.inApp && route === "account" ? t.answer.routeApp.account : t.answer.route[route].text);

/** Above search results, when the words belong to one particular screen. */
export function RouteHint({ ctx, route }: { ctx: ViewContext; route: AnswerRoute }) {
  return (
    <div className={`${s.block} ${s.stack}`} data-route-hint={route}>
      <p>{routeText(ctx, route)}</p>
      <div className={s.row}>
        {route === "account" && ctx.config.links.signIn && <Out link={ctx.config.links.signIn} primary />}
        <RouteAction ctx={ctx} route={route} primary={route !== "account"} />
      </div>
    </div>
  );
}

const talkText = (ctx: ViewContext, talk: SmallTalk, name: string) => t.talk[talk === "about" && ctx.writes ? "aboutApp" : talk](name);

/** The reply to a greeting: fixed words, so nothing is searched, sent or made up. */
export function Talk({ ctx, talk }: { ctx: ViewContext; talk: SmallTalk }) {
  const name = ctx.config.name.replace("™", "");
  return (
    <div className={s.stack} data-answer="TALK">
      <div className={`${s.said} ${s.stack}`}>
        <Title>{t.answer.title(name)}</Title>
        <p>{talkText(ctx, talk, name)}</p>
      </div>
      {(talk === "hello" || talk === "about" || talk === "upset" || talk === "unclear") && <MainChoices ctx={ctx} label={t.welcome.choices} />}
    </div>
  );
}

/** FOUND: the AI could not write an answer, so the closest guide answers in its own words. */
export type Shown = Answer | { type: "TALK"; talk: SmallTalk } | { type: "FOUND"; guides: GuideSummary[]; reply: GuideReply; incident?: boolean; writing?: boolean };

/**
 * Finds out what became of a question whose answer never arrived: waits for
 * one still being written, and returns null when it never got there.
 */
async function outcomeOf(ctx: ViewContext, turn: Turn, signal: AbortSignal): Promise<Answer | null> {
  for (let tries = 0; tries < 30; tries += 1) {
    const found = await withSession(ctx, (token) => aletApi.answerOutcome(token, turn.key, signal));
    if (found.state === "DONE") return found.answer;
    if (found.state === "NOT_RECEIVED") return null;
    await new Promise((done) => setTimeout(done, 1500));
    if (signal.aborted) break;
  }
  throw new AletError("SLOW");
}

/** About the guide whose own words were shown. */
export function FoundRating({ ctx, answer }: { ctx: ViewContext; answer: Extract<Shown, { type: "FOUND" }> }) {
  const first = answer.guides[0];
  return first && !answer.writing ? <Rating ctx={ctx} subject={{ type: "guide", key: first.key, version: first.version }} /> : null;
}

/** Everything asked in this visit, with the newest at the end. */
export function Conversation({ ctx }: { ctx: ViewContext }) {
  const { turns, saved } = ctx;
  const last = turns[turns.length - 1];
  const tick = useTick();
  // To a question that was just asked, but not when coming back to old ones.
  useEffect(() => {
    if (!last || saved.get("turns:seen") === last.id) return;
    saved.set("turns:seen", last.id);
    const box = document.getElementById(`alet-turn-${last.id}`);
    box?.scrollIntoView({ block: "start" });
    box?.focus({ preventScroll: true });
  }, [last, saved]);
  // Until its answer arrives there is nothing below the question to scroll
  // to, so it is brought to the top again then. Not if the reader has moved.
  useEffect(() => {
    const box = last && !saved.has(`answer:${last.id}`) && document.getElementById(`alet-turn-${last.id}`);
    if (!box) return;
    let moved = false;
    const move = () => (moved = true);
    const grown = new ResizeObserver(() => {
      if (moved) grown.disconnect();
      else if (box.querySelector("[data-answer], [data-problem]")) {
        grown.disconnect();
        box.scrollIntoView({ block: "start" });
      }
    });
    const scroller = box.closest<HTMLElement>("[data-alet-scroll]")!;
    const signs = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    signs.forEach((sign) => scroller.addEventListener(sign, move, { passive: true }));
    grown.observe(box);
    return () => {
      grown.disconnect();
      signs.forEach((sign) => scroller.removeEventListener(sign, move));
    };
  }, [last, saved]);
  return (
    <ol className={s.talk} aria-label={t.answer.conversation}>
      {turns.map((turn, i) => (
        <li key={turn.id}>
          {(i === 0 || dayOf(turns[i - 1]!.at) !== dayOf(turn.at)) && <p className={s.today}>{dayOf(turn.at)}</p>}
          <div id={`alet-turn-${turn.id}`} tabIndex={-1} className={`${s.stack} ${s.load}`} data-turn>
            <AnswerView ctx={ctx} turn={turn} tick={tick} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * An answer written by AI, shown only once it is whole and has been checked
 * by the API. Nothing appears while it is being written, so there is never an
 * unchecked sentence or link on the screen.
 */
function AnswerView({ ctx, turn, tick }: { ctx: ViewContext; turn: Turn; tick: number }) {
  /** Why there is no answer, for a word beside the question itself. */
  const [trouble, setTrouble] = useState<AletErrorKind | null>(null);
  const { question, guide, earlier, draft } = turn;
  const loading = ctx.writes ? t.answer.writing : t.answer.loading;
  const name = ctx.config.name.replace("™", "");
  const talk = smallTalk(question);
  const search = (
    <ul className={s.cards}>
      <Card title={t.answer.search} text={t.answer.searchText} onClick={() => ctx.go({ name: "results", query: question.slice(0, 200) })} />
    </ul>
  );
  const another = <Next onClick={ctx.focusComposer}>{t.answer.another}</Next>;
  const explore = <Next onClick={() => ctx.go({ name: "topics" })}>{t.answer.explore}</Next>;
  const shown = (answer: Shown) => {
    if (answer.type === "TALK") return <Talk ctx={ctx} talk={answer.talk} />;
    if (answer.type === "ROUTE") {
      const signIn = ctx.config.links.signIn;
      return (
        <div className={s.stack} data-answer="ROUTE">
          <div className={`${s.said} ${s.stack}`}>
            <Title>{t.answer.title(name)}</Title>
            <p>{answer.route === "moving" && goalIn(question) && providerIn(question) ? t.answer.movingKnown : routeText(ctx, answer.route)}</p>
          </div>
          <RouteRecord ctx={ctx} route={answer.route} question={question} />
          <div className={s.row}>
            {answer.route === "account" && signIn && <Out link={signIn} primary />}
            <RouteAction ctx={ctx} route={answer.route} primary={answer.route !== "account" && !(answer.route === "trust" && claimTopicIn(question)) && !(answer.route === "moving" && goalIn(question))} />
          </div>
          {!ctx.inApp && another}
        </div>
      );
    }
    // Only the mail app is ever sent a HELP answer.
    if (answer.type === "HELP" || (ctx.inApp && answer.type !== "ANSWER")) return <AppAnswer ctx={ctx} answer={answer} turn={turn} name={name} />;
    if (answer.type === "FOUND") {
      const { title } = answer.reply;
      return (
        <div className={s.stack} data-answer="FOUND">
          {answer.incident && <IncidentNote ctx={ctx} />}
          <div className={`${s.said} ${s.stack}`}>
            <Title>{t.answer.title(name)}</Title>
            {answer.writing ? <WritingNote guides={answer.guides} /> : <p>{t.answer.found(title)}</p>}
            <Lines lines={linesFound(answer.reply)} />
          </div>
          <p>{t.answer.more}</p>
          <GuideList guides={answer.guides} ctx={ctx} />
          <FoundRating ctx={ctx} answer={answer} />
          <div>
            {explore}
            {another}
          </div>
        </div>
      );
    }
    if (answer.type === "UNVERIFIED" && answer.outside) {
      return (
        <div className={s.stack} data-answer="OUTSIDE">
          <div className={`${s.said} ${s.stack}`}>
            <Title>{t.answer.title(name)}</Title>
            <p>{t.answer.outside}</p>
            {notEnglish(question) && <p data-language>{t.answer.english}</p>}
          </div>
          <MainChoices ctx={ctx} label={t.welcome.choices} />
        </div>
      );
    }
    if (answer.type !== "ANSWER") {
      return (
        <div className={s.stack} data-answer={answer.type}>
          <div className={`${s.said} ${s.stack}`}>
            <Title>{t.answer.title(name)}</Title>
            <p>{answer.type === "CLARIFY" ? t.answer.clarify(answer.guides.map((g) => g.title)) : t.answer.unverified}</p>
            {answer.guides.length === 0 && <p>{t.answer.which}</p>}
            {notEnglish(question) && <p data-language>{t.answer.english}</p>}
          </div>
          {answer.incident && <IncidentNote ctx={ctx} />}
          {answer.guides.length > 0 && (
            <>
              {answer.type === "UNVERIFIED" && <p>{t.answer.related}</p>}
              <GuideList guides={answer.guides} ctx={ctx} />
            </>
          )}
          <div>
            {explore}
            {another}
          </div>
          {/* Without a form to put the question in, this only leads to the contact page. */}
          <AskTeam ctx={ctx} message={question} label={ctx.config.forms.some((f) => f.kind === "SUPPORT") ? t.answer.team : undefined} />
        </div>
      );
    }
    const text = answer.sentences.map((x) => x.text).join(" ");
    return (
      <div className={s.stack} data-answer="ANSWER">
        {answer.incident && <IncidentNote ctx={ctx} />}
        <div className={`${s.said} ${s.stack}`}>
        <Title>{t.answer.title(name)}</Title>
        {answer.beyond && guide && <p data-beyond>{t.answer.beyond(guide.title)}</p>}
        <Lines lines={linesOf(answer, true)} />
        <p className={s.source} data-unread>
          {t.answer.ai}
        </p>
        </div>
        {answer.also && (
          <div className={s.stack} data-also={answer.also}>
            <p>
              <strong>{t.answer.also}</strong> {routeText(ctx, answer.also)}
            </p>
            <div className={s.row}>
              <RouteAction ctx={ctx} route={answer.also} />
            </div>
          </div>
        )}
        {answer.sources.some((x) => x.notConfirmed) && <p className={s.warning} data-not-confirmed>{t.guide.notConfirmed}</p>}
        {answer.sources.some((x) => x.setupOff) && <p className={s.warning}>{t.guide.setupOff}</p>}
        <h4 className={s.sr}>{t.answer.sources}</h4>
        <ul className={s.cards}>
          {answer.sources.map((source) => (
            <Card
              key={source.number}
              over={t.answer.sourceNumber(source.number)}
              title={source.title}
              text={source.appliesTo ? t.trust.applies(source.appliesTo) : undefined}
              note={`${t.guide.source(source.publishedAt && date(source.publishedAt), source.version)} ${source.reviewedAt ? t.guide.reviewed(date(source.reviewedAt)) : t.guide.unreviewed} ${t.guide.language}`}
              onClick={() => {
                used("source_open");
                ctx.go(source.kind === "GUIDE" ? { name: "guide", key: source.key } : { name: "trust", key: source.key });
              }}
            />
          ))}
        </ul>
        {/* Only the session that asked can rate it, and that has ended for an older one. */}
        {answer.ref && <Rating ctx={ctx} subject={{ type: "answer", ref: answer.ref }} excerpt={{ question, answer: text }} />}
        <div className={s.after}>
          {explore}
          {another}
        </div>
      </div>
    );
  };
  return (
    <>
      <div className={s.asked}>
        <p className={s.sr}>{t.you}</p>
        <p>
          <bdi>{question}</bdi>
        </p>
        {guide && <p className={s.muted}>{t.answer.about(guide.title)}</p>}
        {trouble && DELIVERY[trouble] && <p className={s.muted} data-delivery>{DELIVERY[trouble]}</p>}
      </div>
      <div className={s.reply}>
      <Load<Shown>
        ctx={ctx}
        id={`answer:${turn.id}`}
        keep
        watch={ctx.turns.length + tick}
        recheck={async (kept, signal) => {
          if (kept.type === "ROUTE" || kept.type === "TALK" || kept.type === "HELP") return kept;
          const items = kept.type === "ANSWER" ? kept.sources : kept.guides;
          const live = await stillCurrent<(typeof items)[number]>(items, signal);
          // The words shown came from the first guide.
          if (kept.type === "FOUND" && !live.some((g) => g.key === kept.guides[0]?.key)) return null;
          if (kept.type !== "ANSWER") return { ...kept, guides: live };
          // Written from something that has since changed: not shown again.
          return live.length === items.length ? kept : null;
        }}
        saying={loading}
        waiting={
          <div className={s.stack}>
            <p>{loading}</p>
            {/* Leaving the screen cancels the request. */}
            <button type="button" className={s.button} onClick={() => ctx.stop(turn)}>
              {t.answer.stop}
            </button>
          </div>
        }
        otherwise={search}
        load={async (signal) => {
          if (talk) {
            ctx.answered(turn);
            return { type: "TALK", talk };
          }
          try {
            setTrouble(null);
            // Sent once already, and nothing came back: ask what became of it before sending it again.
            const before = `asked:${turn.key}`;
            const settled = ctx.saved.has(before) ? await outcomeOf(ctx, turn, signal) : null;
            ctx.saved.set(before, true);
            const got = settled ?? await withSession(ctx, (token) => aletApi.answer(token, turn.key, question, guide && { key: guide.key, version: guide.version }, earlier, signal, ctx.writes ? { draft } : undefined));
            // The guide answers it, only not in the AI's words. So the guide's own words do.
            const close = got.type === "UNVERIFIED" && got.near && got.guides[0];
            const article = close && (await aletApi.article(close.key, signal).catch(() => null));
            if (!signal.aborted) ctx.answered(turn);
            used(EVENT[article ? "FOUND" : got.type]);
            if (article && got.type === "UNVERIFIED") {
              const { incident, writing } = got;
              return { type: "FOUND", guides: writing ? [article, ...got.guides.slice(1)] : [article], reply: guideReply(writing ? "" : question, article), incident, writing };
            }
            return got;
          } catch (error) {
            if (error instanceof AletError && (error.kind === "AI_DOWN" || error.kind === "LIMIT") && !signal.aborted) {
              const found = await aletApi.search(question.slice(0, 200), 1, "", signal).catch(() => null);
              // The open guide, unless a search says that others answer it and it does not.
              const key = guide && (!found?.results.length || found.results.some((g) => g.key === guide.key)) ? guide.key : found?.results[0]?.key;
              const article = key ? await aletApi.article(key, signal).catch(() => null) : null;
              if (article && !signal.aborted) {
                ctx.answered(turn);
                used("answer_guide");
                const guides = [article, ...(found?.results ?? []).filter((g) => g.key !== article.key)].slice(0, 3);
                return { type: "FOUND", guides, reply: guideReply(question, article), incident: found?.incident };
              }
            }
            // It can be asked again. The words stay in the box.
            if (!signal.aborted) {
              ctx.answered({ ...turn, question: "" });
              const kind = error instanceof AletError ? error.kind : "OUTAGE";
              setTrouble(kind);
              used("answer_failed");
              // The server has said what happened to it, so there is nothing to look for.
              if (kind !== "LOST" && kind !== "SLOW" && kind !== "OFFLINE" && kind !== "OUTAGE") ctx.saved.delete(`asked:${turn.key}`);
            }
            throw error;
          }
        }}
        done={(answer) => (answer.type === "TALK" ? talkText(ctx, answer.talk, name) : answer.type === "HELP" ? t.answer.helpReady : answer.type === "ANSWER" ? t.answer.ready(answer.sources.length) : answer.type === "ROUTE" ? routeText(ctx, answer.route) : answer.type === "CLARIFY" ? t.answer.clarify(answer.guides.map((g) => g.title)) : answer.type === "FOUND" ? (answer.writing ? writingText(answer.guides) : t.answer.found(answer.reply.title)) : answer.outside && !ctx.inApp ? t.answer.outside : `${ctx.inApp ? t.answer.unverifiedApp : t.answer.unverified}${answer.guides.length ? "" : ` ${t.answer.which}`}`)}
      >
        {(answer) => <>
          {ctx.config.voice && (ctx.config.clearVoice ? canPlay() : canSpeak()) && <ReadAloud ctx={ctx} turn={turn} />}
          {shown(answer)}
        </>}
      </Load>
      </div>
    </>
  );
}

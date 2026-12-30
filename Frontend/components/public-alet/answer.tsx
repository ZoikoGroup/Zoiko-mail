"use client";

import { useEffect } from "react";
import { AletError, aletApi, type Answer, type AnswerRoute, type GuideSummary } from "./api";
import { AppAnswer, Lines, linesFound, linesOf } from "./app-answer";
import { Rating } from "./forms";
import { guideReply, type GuideReply } from "./guide-reply";
import { AskTeam, Card, GuideList, IncidentNote, Load, MainChoices, Next, Out, Title, date, screenOn, stillCurrent, withSession, type Turn, type View, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { smallTalk, type SmallTalk } from "./small-talk";
import { t } from "./text";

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
};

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
      {(talk === "hello" || talk === "about") && <MainChoices ctx={ctx} label={t.welcome.choices} />}
    </div>
  );
}

/** FOUND: the AI could not write an answer, so the closest guide answers in its own words. */
export type Shown = Answer | { type: "TALK"; talk: SmallTalk } | { type: "FOUND"; guides: GuideSummary[]; reply: GuideReply; incident?: boolean };

/** Everything asked in this visit, with the newest at the end. */
export function Conversation({ ctx }: { ctx: ViewContext }) {
  const { turns, saved } = ctx;
  const last = turns[turns.length - 1];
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
    const scroller = box.parentElement!;
    const signs = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    signs.forEach((sign) => scroller.addEventListener(sign, move, { passive: true }));
    grown.observe(box);
    return () => {
      grown.disconnect();
      signs.forEach((sign) => scroller.removeEventListener(sign, move));
    };
  }, [last, saved]);
  return (
    <>
      <p className={s.today}>{t.today}</p>
      {turns.map((turn) => (
        <section key={turn.id} id={`alet-turn-${turn.id}`} tabIndex={-1} className={`${s.stack} ${s.load}`} data-turn>
          <AnswerView ctx={ctx} turn={turn} />
        </section>
      ))}
    </>
  );
}

/**
 * An answer written by AI, shown only once it is whole and has been checked
 * by the API. Nothing appears while it is being written, so there is never an
 * unchecked sentence or link on the screen.
 */
function AnswerView({ ctx, turn }: { ctx: ViewContext; turn: Turn }) {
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
  return (
    <>
      <div className={s.asked}>
        <p className={s.sr}>{t.you}</p>
        <p>
          <bdi>{question}</bdi>
        </p>
        {guide && <p className={s.muted}>{t.answer.about(guide.title)}</p>}
      </div>
      <div className={s.reply}>
      <Load<Shown>
        ctx={ctx}
        id={`answer:${turn.id}`}
        keep
        watch={ctx.turns.length}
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
            const got = await withSession(ctx, (token) => aletApi.answer(token, turn.key, question, guide && { key: guide.key, version: guide.version }, earlier, signal, ctx.writes ? { draft } : undefined));
            // The guide answers it, only not in the AI's words. So the guide's own words do.
            const close = got.type === "UNVERIFIED" && got.near && got.guides[0];
            const article = close && (await aletApi.article(close.key, signal).catch(() => null));
            if (!signal.aborted) ctx.answered(turn);
            return article ? { type: "FOUND", guides: [article], reply: guideReply(question, article), incident: got.type === "UNVERIFIED" ? got.incident : undefined } : got;
          } catch (error) {
            if (error instanceof AletError && (error.kind === "AI_DOWN" || error.kind === "LIMIT") && !signal.aborted) {
              const found = await aletApi.search(question.slice(0, 200), 1, "", signal).catch(() => null);
              // The open guide, unless a search says that others answer it and it does not.
              const key = guide && (!found?.results.length || found.results.some((g) => g.key === guide.key)) ? guide.key : found?.results[0]?.key;
              const article = key ? await aletApi.article(key, signal).catch(() => null) : null;
              if (article && !signal.aborted) {
                ctx.answered(turn);
                const guides = [article, ...(found?.results ?? []).filter((g) => g.key !== article.key)].slice(0, 3);
                return { type: "FOUND", guides, reply: guideReply(question, article), incident: found?.incident };
              }
            }
            // It can be asked again. The words stay in the box.
            if (!signal.aborted) ctx.answered({ ...turn, question: "" });
            throw error;
          }
        }}
        done={(answer) => (answer.type === "TALK" ? talkText(ctx, answer.talk, name) : answer.type === "HELP" ? t.answer.helpReady : answer.type === "ANSWER" ? t.answer.ready(answer.sources.length) : answer.type === "ROUTE" ? routeText(ctx, answer.route) : answer.type === "CLARIFY" ? t.answer.clarify(answer.guides.map((g) => g.title)) : answer.type === "FOUND" ? t.answer.found(answer.reply.title) : `${ctx.inApp ? t.answer.unverifiedApp : t.answer.unverified}${answer.guides.length ? "" : ` ${t.answer.which}`}`)}
      >
        {(answer) => {
          if (answer.type === "TALK") return <Talk ctx={ctx} talk={answer.talk} />;
          if (answer.type === "ROUTE") {
            const signIn = ctx.config.links.signIn;
            return (
              <div className={s.stack} data-answer="ROUTE">
                <div className={`${s.said} ${s.stack}`}>
                  <Title>{t.answer.title(name)}</Title>
                  <p>{routeText(ctx, answer.route)}</p>
                </div>
                <div className={s.row}>
                  {answer.route === "account" && signIn && <Out link={signIn} primary />}
                  <RouteAction ctx={ctx} route={answer.route} primary={answer.route !== "account"} />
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
                  <p>{t.answer.found(title)}</p>
                  <Lines lines={linesFound(answer.reply)} />
                </div>
                <p>{t.answer.more}</p>
                <GuideList guides={answer.guides} ctx={ctx} />
                <div>
                  {explore}
                  {another}
                </div>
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
              <Lines lines={linesOf(answer, true)} />
              <p className={s.source}>{t.answer.ai}</p>
              </div>
              {answer.sources.some((x) => x.setupOff) && <p className={s.warning}>{t.guide.setupOff}</p>}
              <h4 className={s.sr}>{t.answer.sources}</h4>
              <ul className={s.cards}>
                {answer.sources.map((source) => (
                  <Card
                    key={source.number}
                    over={t.answer.sourceNumber(source.number)}
                    title={source.title}
                    text={source.appliesTo ? t.trust.applies(source.appliesTo) : undefined}
                    note={ctx.inApp ? t.guide.source(source.publishedAt && date(source.publishedAt), source.version) : `${t.guide.source(source.publishedAt && date(source.publishedAt), source.version)} ${source.reviewedAt ? t.guide.reviewed(date(source.reviewedAt)) : t.guide.unreviewed} ${t.guide.language}`}
                    onClick={() => ctx.go(source.kind === "GUIDE" ? { name: "guide", key: source.key } : { name: "trust", key: source.key })}
                  />
                ))}
              </ul>
              <Rating ctx={ctx} subject={{ type: "answer", ref: answer.ref }} excerpt={{ question, answer: text }} />
              <div className={s.after}>
                {explore}
                {ctx.inApp ? another : <Next onClick={() => ctx.ask(question, guide, earlier)}>{t.answer.again}</Next>}
              </div>
            </div>
          );
        }}
      </Load>
      </div>
    </>
  );
}

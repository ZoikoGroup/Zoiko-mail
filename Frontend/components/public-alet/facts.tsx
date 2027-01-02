"use client";

import { useEffect, useState } from "react";
import { aletApi, used, type Moving, type Notice, type Plan, type ServiceStatus } from "./api";
import { Rating } from "./forms";
import { AskTeam, Card, Choice, Fallback, IncidentNote, Load, Next, Out, Title, date, screenOn, useKept, useQuiet, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { t } from "./text";

/**
 * Facts published by somebody responsible for them: plans, service status and
 * what works with which provider. Shown as recorded, and "not verified" when
 * there is no record.
 */

const region = (code: string) => {
  try {
    return new Intl.DisplayNames("en-US", { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

function priceOf(plan: Plan): string {
  // A missing price is a question for sales. It is never zero.
  if (plan.amount === null) return t.plans.contactSales;
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: plan.currency, currencyDisplay: "narrowSymbol" }).format(Number(plan.amount));
  return t.plans.price(amount, plan.currency, t.plans.units[plan.unit], t.plans.per[plan.interval]);
}

function AskSales({ ctx, category, label, message, about, second }: { ctx: ViewContext; category: string; label?: string; message?: string; about?: string[]; /** Beside a button that matters more. */ second?: boolean }) {
  const { sales, support } = ctx.config.links;
  const contact = sales ?? support;
  if (ctx.config.forms.some((f) => f.kind === "SALES")) {
    return (
      <button type="button" className={second ? s.button : `${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "request", kind: "SALES", category, message, about })}>
        {label ?? t.contact.askSales}
      </button>
    );
  }
  return contact && <Out link={contact} primary={!second} />;
}

export function Plans({ ctx }: { ctx: ViewContext }) {
  return (
    <Load<{ revision: string; validUntil?: string | null; plans: Plan[]; changed: boolean }>
      ctx={ctx}
      id="plans"
      waiting={t.plans.loading}
      onReturn
      until={({ validUntil }) => validUntil ?? null}
      failed={t.plans.failed}
      otherwise={ctx.config.links.pricing ? <Out link={ctx.config.links.pricing} /> : <AskSales ctx={ctx} category="sales-question" label={t.plans.ask} />}
      load={async (signal) => {
        const found = await aletApi.plans(signal);
        const before = ctx.saved.get("plans:revision");
        ctx.saved.set("plans:revision", found.revision);
        return { ...found, changed: before !== undefined && before !== found.revision };
      }}
      done={({ plans, changed }) => (changed ? t.plans.changed : t.plans.title)}
    >
      {({ plans, changed }) => <PlanList ctx={ctx} plans={plans} changed={changed} />}
    </Load>
  );
}

function PlanList({ ctx, plans, changed }: { ctx: ViewContext; plans: Plan[]; changed: boolean }) {
  const [choice, setChoice] = useKept(ctx, "plans:choice", { market: "", interval: "MONTH" });
  const [picked, setPicked] = useKept<string[]>(ctx, "plans:picked", []);
  const [refused, setRefused] = useState("");
  const { pricing, terms, signIn } = ctx.config.links;

  if (plans.length === 0) {
    return (
      <>
        <Title>{t.plans.title}</Title>
        <p>{pricing ? t.plans.published : t.plans.unpublished}</p>
        <p className={s.muted}>{ctx.inApp ? t.plans.existingApp : t.plans.existing}</p>
        <div className={s.row}>
          {pricing ? <Out link={pricing} primary /> : <AskSales ctx={ctx} category="sales-question" />}
          {signIn && <Out link={signIn} />}
        </div>
        <PlanGuides ctx={ctx} />
      </>
    );
  }
  // Not something a published plan could use as its market.
  const elsewhere = "-";
  const markets = Array.from(new Set(plans.map((p) => p.market))).map((id) => ({ id, label: region(id) })).sort((a, b) => a.label.localeCompare(b.label));
  markets.push({ id: elsewhere, label: t.plans.elsewhere });
  const here = plans.filter((p) => p.market === choice.market);
  const intervals = (["MONTH", "YEAR"] as const).filter((i) => here.some((p) => p.interval === i));
  const interval = intervals.find((i) => i === choice.interval) ?? intervals[0];
  const shown = here.filter((p) => p.interval === interval);
  const compared = shown.filter((p) => picked.includes(p.key));
  const comparing = compared.length > 1;
  const names = Array.from(new Set(compared.flatMap((p) => p.features.map((f) => f.name))));
  // A comparison never carries over to another market or billing period.
  const choose = (next: Partial<typeof choice>) => {
    const now = { ...choice, ...next };
    setChoice(now);
    const there = plans.filter((p) => p.market === now.market);
    const count = there.filter((p) => p.interval === now.interval).length || there.length;
    if (now.market) ctx.announce(count ? t.plans.count(count) : now.market === elsewhere ? t.plans.notListedHere : t.plans.noneHere);
    setPicked([]);
    setRefused("");
  };

  return (
    <>
      <Title>{t.plans.title}</Title>
      {changed && <p className={s.warning}>{t.plans.changed}</p>}
      <p>{t.plans.basis}</p>
      <Choice id="alet-market" label={t.plans.market} value={choice.market} onChange={(market) => choose({ market })} options={markets} empty={t.plans.chooseMarket} />
      {choice.market && intervals.length === 0 && <p>{choice.market === elsewhere ? t.plans.notListedHere : t.plans.noneHere}</p>}
      {intervals.length > 1 && (
        <fieldset className={s.choices}>
          <legend>{t.plans.interval}</legend>
          {intervals.map((i) => (
            <label key={i} className={s.check}>
              <input type="radio" name="alet-interval" checked={interval === i} onChange={() => choose({ interval: i })} />
              <span>{t.plans.intervals[i]}</span>
            </label>
          ))}
        </fieldset>
      )}
      {shown.map((p) => (
        <section key={p.key} className={`${s.block} ${s.stack}`} data-plan={p.key}>
          <h4>{p.title}</h4>
          <p>{p.summary}</p>
          <p>
            <strong>{priceOf(p)}</strong>
          </p>
          {p.taxNote && <p>{p.taxNote}</p>}
          <ul className={s.plain}>
            {p.features.map((f) => (
              <li key={f.name}>
                {f.name}: {t.plans.states[f.state]}
                {f.note ? ` (${f.note})` : ""}
              </li>
            ))}
          </ul>
          {p.terms && p.terms.length > 0 && (
            <ul className={s.plain} aria-label={t.plans.terms}>
              {p.terms.map((term) => (
                <li key={term}>{term}</li>
              ))}
            </ul>
          )}
          <p className={s.muted}>
            {t.plans.source(date(p.effectiveAt), p.version)} {p.reviewedAt ? t.guide.reviewed(date(p.reviewedAt)) : <strong>{t.guide.unreviewed}</strong>}
          </p>
          {shown.length > 1 && (
            <label className={s.check}>
              <input
                type="checkbox"
                checked={picked.includes(p.key)}
                onChange={(e) => {
                  if (!e.target.checked) {
                    setPicked(picked.filter((k) => k !== p.key));
                    setRefused("");
                    return;
                  }
                  const problem = compared.length >= 3 ? t.plans.tooMany : compared.some((x) => x.currency !== p.currency) ? t.plans.currency : "";
                  setRefused(problem);
                  if (problem) ctx.announce(problem);
                  else setPicked([...compared.map((x) => x.key), p.key]);
                }}
              />
              <span>
                {t.plans.compare}
                <span className={s.sr}>: {p.title}</span>
              </span>
            </label>
          )}
          <Rating ctx={ctx} subject={{ type: "guide", key: p.key, version: p.version }} />
        </section>
      ))}
      {refused && <p className={s.problem}>{refused}</p>}
      {shown.length > 1 && compared.length < 2 && <p className={s.muted}>{t.plans.compareHint}</p>}
      {comparing && (
        // One feature after another, so that nothing is cut off on a phone.
        <section className={`${s.block} ${s.stack}`} data-comparison>
          <Comparing />
          <h4>{t.plans.comparing}</h4>
          <Compared title={t.plans.priceLabel} rows={compared.map((p) => [p.title, priceOf(p)])} />
          {compared.some((p) => p.terms?.length) && <Compared title={t.plans.terms} rows={compared.map((p) => [p.title, p.terms?.join(" ") || t.plans.notListed])} />}
          {names.map((name) => (
            <Compared
              key={name}
              title={name}
              rows={compared.map((p) => {
                const f = p.features.find((x) => x.name === name);
                return [p.title, f ? `${t.plans.states[f.state]}${f.note ? ` (${f.note})` : ""}` : t.plans.notListed];
              })}
            />
          ))}
        </section>
      )}
      <p className={s.muted}>
        {t.plans.binding} {ctx.inApp ? t.plans.existingApp : t.plans.existing}
      </p>
      <div className={s.row}>
        <AskSales ctx={ctx} category="sales-question" label={t.plans.ask} about={compared.map((p) => `${p.key}@${p.version}`)} />
        {pricing && <Out link={pricing} />}
        {terms && <Out link={terms} />}
        {signIn && <Out link={signIn} />}
      </div>
      <PlanGuides ctx={ctx} />
    </>
  );
}

/** The guides that belong beside a price. Only the ones with a topic to open. */
function PlanGuides({ ctx }: { ctx: ViewContext }) {
  const open = (id: string, label: string) => {
    const topic = ctx.config.topics.find((x) => x.id === id);
    return topic && <Next onClick={() => ctx.go({ name: "topic", id, label: topic.label })}>{label}</Next>;
  };
  return (
    <div>
      {open("features", t.plans.features)}
      <Next onClick={() => ctx.go({ name: "results", query: "billing and invoices" })}>{t.plans.billing}</Next>
    </div>
  );
}

/** Counts a comparison once, when it appears. */
function Comparing() {
  useEffect(() => used("plans_compared"), []);
  return null;
}

function Compared({ title, rows }: { title: string; rows: string[][] }) {
  return (
    <div>
      <p>
        <strong>{title}</strong>
      </p>
      <ul className={s.plain}>
        {rows.map(([plan, value]) => (
          <li key={plan}>
            {plan}: {value}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The visitor's own time, with UTC beside it so that it can be compared. */
function when(iso: string): string {
  const show = (timeZone?: string) =>
    new Date(iso).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone });
  const [local, utc] = [show(), show("UTC")];
  return local === utc ? utc : `${local} (${utc})`;
}

function NoticeCard({ notice: n, ctx }: { notice: Notice; ctx: ViewContext }) {
  return (
    <section className={`${s.block} ${s.stack}`} data-notice={n.key}>
      <h5>
        {t.status.type[n.type]}: {n.title}
      </h5>
      <p>
        <strong className={s.pill}>{t.status.notice[n.state]}</strong> {t.status.affects}: {n.components.join(", ")}.
        {n.region && ` ${t.status.region}: ${n.region}.`}
      </p>
      {n.summary && <p>{n.summary}</p>}
      {n.overdue && <p>{t.status.overdue}</p>}
      <p>
        {t.status.from}: {when(n.startsAt)}
        {n.endsAt && (
          <>
            <br />
            {t.status.to}: {when(n.endsAt)}
          </>
        )}
      </p>
      {n.type === "incident" && !n.finished && <p>{n.estimatedAt ? `${t.status.estimate}: ${when(n.estimatedAt)}` : t.status.noEstimate}</p>}
      {n.nextUpdateAt && !n.finished && (
        <p>
          {t.status.nextUpdate}: {when(n.nextUpdateAt)}
        </p>
      )}
      {n.type === "maintenance" && !n.finished && (
        <div className={`${s.tinted} ${s.stack}`} data-prepare>
          <p>
            <strong>{t.status.prepare}</strong>
          </p>
          <ul className={s.plain}>
            {t.status.prepareList.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <p className={s.eyebrow}>{t.status.updates}</p>
      <ol className={s.updates}>
        {n.updates.map((u) => (
          <li key={u.version}>
            <strong>{t.status.notice[u.state]}</strong> <span className={s.muted}>
              {t.status.revision(u.version)}, {when(u.publishedAt)}
            </span>
            <p>{u.text}</p>
          </li>
        ))}
      </ol>
      {n.version && (
        <>
          <p className={s.muted}>{t.status.by(n.version)}</p>
          <Rating ctx={ctx} subject={{ type: "guide", key: n.key, version: n.version }} />
        </>
      )}
    </section>
  );
}

type Seen = ServiceStatus & { checkedAt: string; withdrawn: boolean };

/** What a screen reader hears: what is open, how far it has got and what is not working. */
function spoken(d: Seen): string {
  const current = d.notices.filter((n) => !n.finished);
  const bad = d.verified ? d.components.filter((c) => c.state !== "OPERATIONAL" && c.state !== "UNKNOWN") : [];
  return [
    d.withdrawn && t.status.withdrawn,
    d.verified ? t.status.ready(current.length) : t.status.unverified,
    ...current.map((n) => t.status.latest(n.title, t.status.notice[n.state], n.updates[0]?.version, n.estimatedAt ? when(n.estimatedAt) : undefined)),
    bad.length > 0 && t.status.troubled(bad.map((c) => `${c.label}, ${t.status.states[c.state].slice(2).toLowerCase()}`).join("; ")),
  ].filter(Boolean).join(" ");
}

/** The published status in a line or two, for an answer about it. Nothing is said if it cannot be had. */
export function LiveStatus() {
  const data = useQuiet((signal) => aletApi.status(signal));
  if (!data) return null;
  const current = data.notices.filter((n) => !n.finished);
  return (
    <div className={`${s.block} ${s.stack}`} data-live-status>
      {data.sample && (data.verified || current.length > 0) && <p className={s.warning}>{t.status.sample}</p>}
      <p>{data.verified && data.confirmedAt && data.validUntil ? t.status.verified(when(data.confirmedAt), when(data.validUntil)) : t.status.unverified}</p>
      {current.map((n) => (
        <p key={n.key}>
          <strong>{t.status.type[n.type]}:</strong> {t.status.latest(n.title, t.status.notice[n.state], undefined, n.estimatedAt ? when(n.estimatedAt) : undefined)}
        </p>
      ))}
      {data.verified && current.length === 0 && <p>{t.status.none}</p>}
    </div>
  );
}

export function Status({ ctx }: { ctx: ViewContext }) {
  const { statusPage } = ctx.config.links;
  const help = screenOn(ctx, "problems");
  return (
    <Load<Seen> ctx={ctx} id="status" waiting={t.status.loading} load={async (signal) => {
        const found = await aletApi.status(signal);
        // One that was open, and is not there at all now, was taken back.
        const before = (ctx.saved.get("status:open") as string[] | undefined) ?? [];
        ctx.saved.set("status:open", found.notices.filter((n) => !n.finished).map((n) => n.key));
        return { ...found, checkedAt: new Date().toISOString(), withdrawn: before.some((key) => !found.notices.some((n) => n.key === key)) };
      }}
      // Says what is open and how far it has got, so that a change is heard
      // and a refresh that found nothing new is not.
      done={spoken}
      until={(d) => [d.validUntil, ...d.notices.map((n) => n.validUntil)].filter((x): x is string => Boolean(x)).sort()[0] ?? null}
      onReturn="keep"
      otherwise={
        <>
          {statusPage && <Out link={statusPage} />}
          {help && (
            <button type="button" className={s.button} onClick={() => ctx.go({ name: "problems" })}>
              {t.status.help}
            </button>
          )}
          <AskTeam ctx={ctx} label={t.status.ask} />
        </>
      }
    >
      {(read, doubt, again) => {
        const data = doubt ? { ...read, verified: false } : read;
        const current = data.notices.filter((n) => !n.finished);
        const finished = data.notices.filter((n) => n.finished);
        // Without a confirmation that still counts, no part is said to work.
        const stateOf = (c: (typeof data.components)[number]) => (data.verified ? c.state : "UNKNOWN");
        return (
          <>
            <Title>{t.status.title}</Title>
            {data.sample && (data.confirmedAt || data.notices.length > 0) && <p className={s.warning} data-sample>{t.status.sample}</p>}
            {data.withdrawn && <p className={s.warning}>{t.status.withdrawn}</p>}
            <p className={data.verified ? undefined : s.warning}>
              {!data.verified && <strong className={s.warned}>{t.status.notVerified}</strong>}
              {data.verified && data.confirmedAt && data.validUntil ? t.status.verified(when(data.confirmedAt), when(data.validUntil)) : data.stale && data.confirmedAt ? t.status.stale(when(data.confirmedAt)) : t.status.unverified}
            </p>
            {data.components.length > 0 && (
              <>
                <h4 className={s.eyebrow}>{t.status.parts}</h4>
                <ul className={s.parts}>
                  {data.components.map((c) => (
                    <li key={c.id} data-component={c.id} data-state={stateOf(c)}>
                      <span className={s.dot} aria-hidden>
                        {t.status.states[stateOf(c)].slice(0, 1)}
                      </span>
                      <span>
                        <strong>{c.label}</strong>
                        <span className={s.sr}>: </span>
                        <span className={s.muted}>{t.status.states[stateOf(c)].slice(2)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h4 className={s.eyebrow}>{t.status.current}</h4>
            {current.length ? current.map((n) => <NoticeCard key={n.key} notice={n} ctx={ctx} />) : <p>{t.status.none}</p>}
            {finished.length > 0 && (
              <>
                <h4 className={s.eyebrow}>{t.status.finished}</h4>
                {finished.map((n) => (
                  <NoticeCard key={n.key} notice={n} ctx={ctx} />
                ))}
              </>
            )}
            <p className={s.muted}>
              {t.status.checked(when(data.checkedAt))} {t.status.note}
            </p>
            <div className={s.row}>
              {help && (
                <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "problems" })}>
                  {t.status.help}
                </button>
              )}
              <button type="button" className={s.button} onClick={again}>
                {t.checkAgain}
              </button>
              {statusPage && <Out link={statusPage} />}
              {ctx.config.forms.some((f) => f.kind === "SUPPORT") && <AskTeam ctx={ctx} label={t.status.ask} />}
            </div>
            <Fallback ctx={ctx} />
          </>
        );
      }}
    </Load>
  );
}

export function Problems({ ctx }: { ctx: ViewContext }) {
  return (
    <Load ctx={ctx} id="problems" waiting={t.problems.loading} load={(signal) => aletApi.problems(signal)} done={() => t.problems.ready}>
      {({ routes }) => (
        <>
          <Title>{t.problems.title}</Title>
          <p>{t.problems.text}</p>
          {routes.some((r) => r.incident) && (
            <IncidentNote ctx={ctx} about={routes.filter((r) => r.incident).map((r) => r.title).join(", ")} />
          )}
          <ul className={s.cards}>
            {routes.map((r, i) =>
              r.guideKey ? (
                <Card key={r.id} number={i + 1} title={r.title} text={r.description} onClick={() => ctx.go({ name: "guide", key: r.guideKey!, marks: true, problem: r.id })} />
              ) : (
                <li key={r.id} className={`${s.block} ${s.numbered}`}>
                  <span className={s.badge} aria-hidden>
                    {i + 1}
                  </span>
                  <div>
                    <strong>{r.title}</strong>
                    <p className={s.muted}>{t.problems.unpublished}</p>
                  </div>
                </li>
              )
            )}
            <Card number={routes.length + 1} {...t.problems.account} onClick={() => ctx.go({ name: "security" })} />
          </ul>
          <p className={s.strip}>{t.problems.only}</p>
          <button type="button" className={s.button} onClick={() => ctx.go({ name: "contact" })}>
            {t.problems.person}
          </button>
        </>
      )}
    </Load>
  );
}

const loadMoving = (ctx: ViewContext) => ({
  ctx,
  waiting: t.moving.loading,
  load: (signal: AbortSignal) => aletApi.moving(signal),
  otherwise: (
    <>
      <p>{t.moving.unavailable}</p>
      <button type="button" className={s.button} onClick={() => ctx.go({ name: "topic", id: "connections", label: ctx.config.topics.find((x) => x.id === "connections")?.label ?? t.moving.general })}>
        {t.moving.general}
      </button>
    </>
  ),
});

type Told = Partial<Record<keyof typeof t.moving.ask, string>>;
const QUESTIONS = Object.keys(t.moving.ask) as Array<keyof typeof t.moving.ask>;
/** Answers that leave nothing to plan. */
const nothingToPlan = (id: keyof typeof t.moving.ask, answer: string | undefined) => !answer || answer === "No" || (id === "dns" && answer === "Yes") || answer === "I can";

/** Broad and optional. It changes only what is shown on this screen. */
function Readiness({ told, setTold, open }: { told: Told; setTold: (told: Told) => void; open: boolean }) {
  return (
    <details className={`${s.block} ${s.stack}`} open={open}>
      <summary>{t.moving.questions}</summary>
      <p className={s.muted}>{t.moving.questionsText}</p>
      {QUESTIONS.map((id) => (
        <Choice key={id} id={`alet-ready-${id}`} label={t.moving.ask[id].label} value={told[id] ?? ""} onChange={(v) => setTold({ ...told, [id]: v || undefined })} options={t.moving.ask[id].options.map((x) => ({ id: x, label: x }))} empty={t.moving.any} />
      ))}
    </details>
  );
}

export function MovingView({ ctx }: { ctx: ViewContext }) {
  const [provider, setProvider] = useKept(ctx, "moving:provider", "");
  return (
    <Load<Moving> {...loadMoving(ctx)} id="moving" done={() => t.moving.ready}>
      {({ goals, providers }) => (
        <>
          <Title>{t.moving.title}</Title>
          <p>
            {t.moving.text} {t.moving.different}
          </p>
          <ul className={s.cards}>
            {goals.map((g, i) => (
              <Card key={g.id} number={i + 1} title={g.title} text={g.description} onClick={() => ctx.go({ name: "goal", id: g.id })} />
            ))}
          </ul>
          <h4 className={s.eyebrow} id="alet-source">
            {t.moving.source}
          </h4>
          <div className={s.chips} role="group" aria-labelledby="alet-source">
            {providers.map((p) => (
              <button key={p.id} type="button" className={s.toggle} aria-pressed={provider === p.id} onClick={() => setProvider(provider === p.id ? "" : p.id)}>
                {p.label}
              </button>
            ))}
          </div>
          <p className={s.warning}>{t.moving.boundary}</p>
        </>
      )}
    </Load>
  );
}

export function MovingGoal({ ctx, id }: { ctx: ViewContext; id: string }) {
  // Kept across goals, because it is still true when the goal changes.
  const [provider, setProvider] = useKept(ctx, "moving:provider", "");
  const [told, setTold] = useKept<Told>(ctx, "moving:told", {});
  return (
    // Asked for again each time: support can be withdrawn.
    <Load<Moving> {...loadMoving(ctx)} id={`goal:${id}`} onReturn="keep" done={({ goals }) => goals.find((g) => g.id === id)?.title ?? t.moving.ready}>
      {({ goals, providers }, doubt) => {
        const goal = goals.find((g) => g.id === id)!;
        const record = goal.support.find((x) => x.provider === provider);
        const support = record && doubt ? { ...record, state: "NOT_VERIFIED" as const, caveats: [] } : record;
        const answers = QUESTIONS.filter((q) => told[q]).map((q) => [t.moving.ask[q].label, told[q]!]);
        const from = providers.find((p) => p.id === provider)?.label;
        const summary = [[t.moving.goal, goal.title], ...(from ? [[t.moving.from, from]] : []), ...answers];
        const plan = QUESTIONS.filter((q) => !nothingToPlan(q, told[q]));
        return (
          <>
            <Title>{goal.title}</Title>
            <p>{goal.description}.</p>
            <p className={s.strip}>{id === "migrate" ? t.moving.onlyMove : t.moving.only}</p>
            <Choice id="alet-provider" label={t.moving.provider} value={provider} onChange={(next) => { setProvider(next); const now = goal.support.find((x) => x.provider === next); if (now) ctx.announce(t.moving.states[now.state]); }} options={providers} empty={t.moving.chooseProvider} />
            {support && (
              <div className={`${s.block} ${s.stack}`} data-support={support.state}>
                <p>
                  <strong>{t.moving.states[support.state]}</strong>
                </p>
                {support.state === "NOT_VERIFIED" && <p>{doubt ? t.moving.unverifiedNow : t.moving.notVerified}</p>}
                {support.caveats.map((c) => (
                  <p key={c}>{c}</p>
                ))}
                {support.key && support.version && (
                  <>
                    <p className={s.muted}>
                      {support.reviewedAt && t.guide.reviewed(date(support.reviewedAt))} {t.moving.version(support.version)}
                    </p>
                    <Rating ctx={ctx} subject={{ type: "guide", key: support.key, version: support.version }} />
                  </>
                )}
              </div>
            )}
            {id === "migrate" && (
              <p>
                {t.moving.scope} {t.moving.timing}
              </p>
            )}
            {id === "host" && <p className={s.warning}>{t.moving.host}</p>}
            <Readiness told={told} setTold={(next) => { setTold(next); ctx.announce(t.moving.summaryReady(QUESTIONS.filter((q) => !nothingToPlan(q, next[q])).length)); }} open={id === "migrate"} />
            {answers.length > 0 && (
              <section className={`${s.block} ${s.stack}`} data-summary>
                <h4>{t.moving.summary}</h4>
                <ul className={s.plain}>
                  {summary.map(([label, value]) => (
                    <li key={label}>
                      {label}: {value}
                    </li>
                  ))}
                </ul>
                {plan.map((q) => (
                  <p key={q}>{t.moving.plan[q]}</p>
                ))}
              </section>
            )}
            <p>{t.moving.handoff}</p>
            {!goal.guideKey && <p className={s.muted}>{t.moving.noChecklist}</p>}
            <div className={s.row}>
              {goal.guideKey && (
                <button type="button" className={`${s.button} ${s.primary}`} onClick={() => ctx.go({ name: "guide", key: goal.guideKey!, marks: true })}>
                  {t.moving.checklist}
                </button>
              )}
              <AskSales ctx={ctx} category="migration" message={summary.map(([label, value]) => `${label}: ${value}`).join("\n")} second={Boolean(goal.guideKey)} />
            </div>
            <p className={s.muted}>
              {t.moving.done} {t.moving.boundary}
            </p>
          </>
        );
      }}
    </Load>
  );
}

"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AletError, aletApi, newKey, used, type AletErrorKind, type Excerpt, type FieldId, type Preview, type RequestInput, type Subject } from "./api";
import { Choice, Fallback, Out, Reference, Title, useKept, withSession, type View, type ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { looksLikeSecret } from "./secret-screen";
import { t } from "./text";

const kindOf = (error: unknown): AletErrorKind => (error instanceof AletError ? error.kind : "OUTAGE");

/** What went wrong, for something that was certainly not sent. */
function refusal(kind: AletErrorKind): string {
  switch (kind) {
    case "RATE_LIMITED": return t.send.limited;
    case "SUBMIT_LIMIT": return t.send.tooMany;
    case "REFUSED": return t.send.refused;
    case "SESSION": return t.send.ended;
    case "CHANGED": return t.send.changed;
    case "PLANS_CHANGED": return t.send.plansChanged;
    case "CLOSED": return t.send.closed;
    case "SENSITIVE": return t.request.secret;
    case "SUBJECT": return t.send.subject;
    case "INVALID": return t.send.invalid;
    default: return t.send.failed;
  }
}

type Phase = "editing" | "review" | "sending" | "unknown" | "checking" | "done";
interface Sending {
  phase: Phase;
  /** The same for every attempt at one reviewed request. */
  key: string;
  /** The session it was sent in: only that one can ask about it. */
  token: string;
  reference: string;
  problem: string;
  /** Refused, so another way to reach the team is shown. */
  elsewhere?: boolean;
  /** Its session is over: nobody can find out any more. */
  lost?: boolean;
}
const IDLE: Sending = { phase: "editing", key: "", token: "", reference: "", problem: "" };

/**
 * Sending something once. Whenever the answer is lost, the screen says that
 * the outcome is unknown and asks the server; it never guesses, and never
 * sends again by itself.
 */
function useSending(ctx: ViewContext, id: string) {
  const report = id.startsWith("reporting:");
  const sales = id === "sending:SALES";
  const count = (what: "sent" | "failed" | "unknown") => used(report ? (what === "sent" ? "report_sent" : "report_failed") : `form_${what}`);
  const [kept, setState] = useKept<Sending>(ctx, id, IDLE);
  // Left while it was on its way: the outcome was never seen.
  const [wasLeft, setWasLeft] = useState(kept.phase === "sending" || kept.phase === "checking");
  const state: Sending = wasLeft ? { ...kept, phase: "unknown" } : kept;
  const set = (next: Partial<Sending>) => {
    setWasLeft(false);
    const merged = { ...state, ...next };
    setState(merged);
    return merged;
  };

  const send = async (request: (token: string, key: string) => Promise<{ reference: string }>) => {
    if (state.phase === "sending") return;
    let now = set({ phase: "sending", problem: "", elsewhere: false });
    ctx.announce(sales ? t.send.sendingSales : t.send.sendingIt);
    const finish = (next: Partial<Sending>) => {
      now = { ...now, ...next };
      setState(now);
    };
    try {
      const { reference } = await request(now.token, now.key);
      finish({ phase: "done", reference });
      count("sent");
    } catch (error) {
      const kind = kindOf(error);
      count(kind === "OUTAGE" || kind === "OFFLINE" ? "unknown" : "failed");
      if (kind === "OUTAGE" || kind === "OFFLINE") return finish({ phase: "unknown", problem: t.send.unknownTitle });
      if (kind === "SESSION") ctx.forget();
      // The form, its reasons or whether it is open may have changed.
      if (kind === "CHANGED" || kind === "CLOSED" || kind === "REFUSED") ctx.refresh();
      finish({
        // These were refused, so there is nothing to look for.
        phase: kind === "RATE_LIMITED" || kind === "SUBMIT_LIMIT" || kind === "REFUSED" ? "review" : "editing",
        elsewhere: ["SUBMIT_LIMIT", "REFUSED", "CLOSED"].includes(kind),
        problem: refusal(kind),
      });
    }
  };

  const check = async () => {
    set({ phase: "checking", problem: "" });
    ctx.announce(t.send.checking);
    const finish = (next: Partial<Sending>) => {
      setState({ ...state, ...next });
    };
    try {
      const { saved, receipt } = await aletApi.outcome(state.token, state.key);
      if (saved && receipt) finish({ phase: "done", reference: receipt.reference, problem: "" });
      else finish({ phase: "review", problem: t.send.notSaved });
    } catch (error) {
      const lost = kindOf(error) === "SESSION";
      if (lost) ctx.forget();
      finish({ phase: "unknown", lost, problem: lost ? t.send.cantCheck : t.send.stillUnknown });
    }
  };
  const reset = () => setState(IDLE);
  return { state, set, send, check, reset };
}

function Problem({ children }: { children: string }) {
  return children ? (
    <p id="alet-form-problem" className={s.problem} role="alert">
      {children}
    </p>
  ) : null;
}

function Unknown({ ctx, state, check, reset, kind }: { ctx: ViewContext; state: Sending; check: () => Promise<void>; reset: () => void; kind?: string }) {
  return (
    <div className={s.stack} data-phase="unknown">
      <Title take>{t.send.unknownTitle}</Title>
      <p>{t.send.unknown}</p>
      <Problem>{state.problem === t.send.unknownTitle ? "" : state.problem}</Problem>
      {state.lost ? (
        <>
          <p>{t.send.freshNote}</p>
          <button type="button" className={s.button} onClick={reset}>
            {t.send.fresh}
          </button>
        </>
      ) : (
        <button type="button" className={`${s.button} ${s.primary}`} onClick={() => void check()} aria-disabled={state.phase === "checking"}>
          {state.phase === "checking" ? t.send.checking : t.send.check}
        </button>
      )}
      <Fallback ctx={ctx} kind={kind} />
    </div>
  );
}

/** What the visitor agreed to, with the notice it was shown beside. */
function Notice({ ctx, version }: { ctx: ViewContext; version?: string | null }) {
  const { privacy } = ctx.config.links;
  return (
    <div className={s.stack} data-notice-version={version ?? ""}>
      {version && <p className={s.muted}>{t.send.notice(version)}</p>}
      {privacy && <Out link={privacy} />}
    </div>
  );
}

/** People never see or reach this. Simple bots fill in every field. */
function Trap({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className={s.trap} aria-hidden>
      <input type="text" name="alet-website" tabIndex={-1} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** How far it has got: only for the session that sent it, and only while that is open. */
function Progress({ ctx, state }: { ctx: ViewContext; state: Sending }) {
  const [said, setSaid] = useState("");
  const look = async () => {
    const say = (words: string) => {
      setSaid(words);
      ctx.announce(words);
    };
    try {
      const { progress } = await aletApi.outcome(state.token, state.key);
      say(progress ? t.send.progressIs[progress] : t.send.progressUnknown);
    } catch (error) {
      say(kindOf(error) === "SESSION" ? t.send.progressUnknown : t.send.progressFailed);
    }
  };
  return (
    <div data-progress>
      <button type="button" className={s.link} onClick={() => void look()}>
        {t.send.progress}
      </button>
      {said && <p>{said}</p>}
    </div>
  );
}

function Receipt({ ctx, title, text, state, rows = [], onDone }: { ctx: ViewContext; title: string; text: string; state: Sending; rows?: Array<[string, string | null | undefined]>; onDone: () => void }) {
  const { setSent } = ctx;
  useEffect(() => {
    setSent(true);
    return () => setSent(false);
  }, [setSent]);
  return (
    <div className={s.stack} data-phase="done">
      <Title take>{title}</Title>
      <p>
        {t.send.reference}: <strong>
          <Reference ctx={ctx} value={state.reference} />
        </strong>
      </p>
      {rows.length > 0 && <Shown rows={rows} />}
      <p>{text}</p>
      <Progress ctx={ctx} state={state} />
      <button type="button" className={s.button} onClick={() => { onDone(); ctx.back(); }}>
        {t.send.done}
      </button>
    </div>
  );
}

function Shown({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  return (
    <dl className={s.shown}>
      {rows.map(([label, value]) =>
        value ? (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <bdi>{value}</bdi>
            </dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

/** The same check as the API's (public-alet.schema.ts). */
const NAME = String.raw`[\p{L}\p{N}!#$%&'*+/=?^_\x60{|}~-]+`;
const EMAIL = new RegExp(String.raw`^${NAME}(?:\.${NAME})*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]+|\p{L}{2,})$`, "iu");

/** Of a question put in the message for the visitor. */
const MAX_PREFILLED = 1000;

type Draft = { category: string } & Record<FieldId, string>;

/** Draft, review, agree, send. Nothing leaves this page before the review. */
export function RequestForm({ ctx, view }: { ctx: ViewContext; view: Extract<View, { name: "request" }> }) {
  const { kind, about = [] } = view;
  const form = ctx.config.forms.find((f) => f.kind === kind);
  const [draft, setDraft] = useKept<Draft>(ctx, `draft:${kind}`, { category: "", email: "", name: "", organization: "", teamSize: "", message: "" });
  const [preview, setPreview] = useKept<Preview | null>(ctx, `preview:${kind}`, null);
  const { state, set, send, check, reset } = useSending(ctx, `sending:${kind}`);
  const [errors, setErrors] = useState<Partial<Record<FieldId | "category", string>>>({});
  const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false);
  const [updates, setUpdates] = useState(false);
  const [trap, setTrap] = useState("");
  // Focus follows the visitor back from the review to the form.
  const [returned, setReturned] = useState(false);
  const [prefilled, setPrefilled] = useKept(ctx, `prefilled:${kind}`, "");

  // What the visitor chose to get here wins over an older draft, but only
  // once: coming back to this screen must not undo a change made since.
  useEffect(() => {
    if (ctx.saved.get(`from:${kind}`) === view) return;
    ctx.saved.set(`from:${kind}`, view);
    if (!view.category && !view.message) return;
    setDraft({ ...draft, category: view.category ?? draft.category, message: draft.message.trim() ? draft.message : (view.message ?? "").slice(0, MAX_PREFILLED) });
    if (view.message && !draft.message.trim()) {
      setPrefilled(view.message.slice(0, MAX_PREFILLED));
      ctx.announce(t.request.prefilled);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, kind]);

  if (!form) {
    return (
      <>
        <Title>{t.contact.title}</Title>
        <p>{t.send.closed}</p>
        <Fallback ctx={ctx} kind={kind} />
      </>
    );
  }
  const label = (id: string) => form.categories.find((c) => c.id === id)?.label ?? id;
  /** The same list before sending and on the receipt. */
  const rowsOf = ({ input, recipient, about: plans }: Preview): Array<[string, string | null | undefined]> => [
    [t.request.goesTo, recipient],
    [t.request.category, label(input.category)],
    ...form.fields.map(({ id }): [string, string | null] => [t.request.fields[id], input[id]]),
    [t.request.plans, plans?.join(", ")],
  ];
  if (state.phase === "done") return <Receipt ctx={ctx} title={t.request.confirmedFor[kind] ?? t.request.confirmed} text={t.request.confirmedTextFor[kind] ?? t.request.confirmedText} state={state} rows={preview ? rowsOf(preview) : []} onDone={() => { reset(); setDraft({ ...draft, category: "", message: "" }); }} />;
  if (state.phase === "unknown" || state.phase === "checking") return <Unknown ctx={ctx} state={state} check={check} reset={() => { setReturned(true); reset(); }} kind={kind} />;

  if ((state.phase === "review" || state.phase === "sending") && preview) {
    const { input } = preview;
    const sending = state.phase === "sending";
    const submit = (event: FormEvent) => {
      event.preventDefault();
      if (!agree) {
        set({ problem: t.send.needConsent });
        document.getElementById("alet-agree")?.focus();
        return;
      }
      void send((token, key) => aletApi.submit(token, key, { request: input, reviewToken: preview.reviewToken, consent: true, marketingOptIn: updates, leaveEmpty: trap }));
    };
    return (
      <form key="review" onSubmit={submit} className={s.stack} data-phase="review">
        <Title take>{t.request.reviewTitle}</Title>
        <p>{t.request.reviewText}</p>
        <Shown rows={rowsOf(preview)} />
        <Notice ctx={ctx} version={preview.noticeVersion} />
        <Trap value={trap} onChange={setTrap} />
        <label className={s.check}>
          <input id="alet-agree" type="checkbox" aria-required checked={agree} onChange={(e) => setAgree(e.target.checked)} aria-describedby={state.problem ? "alet-form-problem" : undefined} />
          <span>{preview.consent}</span>
        </label>
        {form.marketing && (
          <label className={s.check}>
            <input type="checkbox" checked={updates} onChange={(e) => setUpdates(e.target.checked)} />
            <span>{form.marketing}</span>
          </label>
        )}
        <Problem>{state.problem}</Problem>
        {state.elsewhere && <Fallback ctx={ctx} kind={kind} />}
        <div className={s.row}>
          <button type="submit" className={`${s.button} ${s.primary}`} aria-disabled={sending || !agree}>
            {sending ? t.send.sending : state.problem === t.send.notSaved ? t.send.again : (t.request.submitFor[`${kind}:${input.category}`] ?? t.request.submitFor[kind] ?? t.request.submit)}
          </button>
          {!sending && (
            <button type="button" className={s.button} onClick={() => { setAgree(false); setReturned(true); set({ phase: "editing", problem: "" }); }}>
              {t.send.edit}
            </button>
          )}
        </div>
        <p className={s.muted}>{t.request.referenceNote}</p>
      </form>
    );
  }

  const change = (id: keyof Draft) => (value: string) => {
    setDraft({ ...draft, [id]: value });
    if (errors[id]) setErrors({ ...errors, [id]: undefined });
  };
  const review = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found: typeof errors = {};
    if (!draft.category) found.category = t.request.needCategory;
    for (const { id, required } of form.fields) {
      const value = draft[id].trim();
      if (id === "email" && !EMAIL.test(value)) found.email = t.request.needEmail;
      else if (required && !value) found[id] = t.request.needField;
      else if (looksLikeSecret(value)) found[id] = t.request.secret;
    }
    setErrors(found);
    const first = (["category", ...form.fields.map((f) => f.id)] as const).find((id) => found[id]);
    if (first) {
      document.getElementById(`alet-${first}`)?.focus();
      return;
    }
    const asked = new Set(form.fields.map((f) => f.id));
    const optional = (id: Exclude<FieldId, "email">) => (asked.has(id) && draft[id].trim() ? draft[id] : null);
    const input: RequestInput = {
      kind, category: draft.category, email: draft.email.trim(),
      name: optional("name"), organization: optional("organization"), teamSize: optional("teamSize"), message: optional("message"),
      ...(about.length ? { about } : {}),
    };
    setBusy(true);
    try {
      const [token, checked] = await withSession(ctx, async (x) => [x, await aletApi.preview(x, input)] as const);
      setPreview(checked);
      setAgree(false);
      set({ phase: "review", key: newKey(), token, problem: "" });
      used("form_review");
    } catch (error) {
      const problem = kindOf(error);
      if (problem === "CLOSED" || problem === "REFUSED") ctx.refresh();
      // Beside the detail it is about, when the API says which one.
      const named = (["category", ...form.fields.map((f) => f.id)] as const).filter((id) => error instanceof AletError && error.info.fields?.includes(id));
      setErrors(Object.fromEntries(named.map((id) => [id, id === "category" ? t.request.needCategory : id === "email" ? t.request.needEmail : t.send.invalid])));
      set({ problem: refusal(problem), elsewhere: problem === "REFUSED" });
    } finally {
      setBusy(false);
    }
  };

  const describe = (id: FieldId | "category") => ({
    ...(id === "category" || form.fields.find((f) => f.id === id)?.required ? { "aria-required": true } : {}),
    ...(errors[id] ? { "aria-invalid": true, "aria-describedby": `alet-${id}-error` } : {}),
  });
  const field = ({ id, required }: { id: FieldId; required: boolean }): ReactNode => {
    const text = `${t.request.fields[id]}${required ? "" : t.request.optional}`;
    if (id === "teamSize") {
      return <Choice key={id} id="alet-teamSize" label={text} value={draft.teamSize} onChange={change("teamSize")} empty={t.request.choose} options={t.request.teamSizes.map((x) => ({ id: x, label: x }))} />;
    }
    const common = {
      id: `alet-${id}`,
      value: draft[id],
      onChange: (e: { target: { value: string } }) => change(id)(e.target.value),
      ...describe(id),
    };
    return (
      <div key={id} className={s.field}>
        <label htmlFor={`alet-${id}`}>{text}</label>
        {id === "message" ? (
          <>
            {prefilled && draft.message === prefilled && (
              <p className={s.muted} data-prefilled>
                {t.request.prefilled}{" "}
                <button type="button" className={s.link} onClick={() => { change("message")(""); setPrefilled(""); document.getElementById("alet-message")?.focus(); }}>
                  {t.request.prefilledUndo}
                </button>
              </p>
            )}
            <textarea {...common} dir="auto" rows={5} maxLength={2000} />
          </>
        ) : (
          <input {...common} dir={id === "email" ? "ltr" : "auto"} type={id === "email" ? "email" : "text"} autoComplete={id === "email" ? "email" : id === "name" ? "name" : "organization"} maxLength={id === "email" ? 254 : 120} />
        )}
        {errors[id] && <p id={`alet-${id}-error`} className={s.problem}>{errors[id]}</p>}
      </div>
    );
  };

  return (
    // A key for each step, so that its title takes focus every time and not only the first.
    <form key="editing" onSubmit={(e) => void review(e)} noValidate className={`${s.stack} ${s.caps}`} data-phase="editing">
      <Title take={Boolean(state.problem) || returned}>{form.title}</Title>
      <Problem>{state.problem}</Problem>
      {state.elsewhere && <Fallback ctx={ctx} kind={kind} />}
      <p>{form.intro}</p>
      <p className={s.muted}>{t.request.required}</p>
      <div className={s.field}>
        <label htmlFor="alet-category">{t.request.category}</label>
        <select id="alet-category" value={draft.category} onChange={(e) => change("category")(e.target.value)} {...describe("category")}>
          <option value="">{t.request.choose}</option>
          {form.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        {errors.category && <p id="alet-category-error" className={s.problem}>{errors.category}</p>}
      </div>
      {form.fields.map(field)}
      <p className={s.warning}>{t.request.warning}</p>
      <button type="submit" className={`${s.button} ${s.primary}`} aria-disabled={busy}>
        {busy ? t.send.checking : t.send.review}
      </button>
    </form>
  );
}

/** Yes or no about one guide or answer. "No" offers a report, and sends nothing else. */
export function Rating({ ctx, subject, excerpt }: { ctx: ViewContext; subject: Subject; excerpt?: Excerpt }) {
  const [given, setGiven] = useKept<boolean | null>(ctx, `rating:${JSON.stringify(subject)}`, null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  if (!ctx.config.feedback) return null;

  const rate = async (helpful: boolean) => {
    if (busy || given === helpful) return;
    setBusy(true);
    setFailed("");
    try {
      await withSession(ctx, (token) => aletApi.rate(token, subject, helpful));
      setGiven(helpful);
      used(helpful ? "rating_yes" : "rating_no");
      ctx.announce(helpful ? t.rating.thanks : t.rating.thanksNo);
    } catch (error) {
      const why = kindOf(error) === "SUBJECT" ? t.send.subject : kindOf(error) === "RATE_LIMITED" ? t.rating.tooMany : t.rating.failed;
      setFailed(why);
      ctx.announce(why);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${s.block} ${s.stack}`} data-rating>
      <div className={s.row} role="group" aria-label={t.rating.ask}>
        <span className={s.ask} aria-hidden>{t.rating.ask}</span>
        {[true, false].map((helpful) => (
          <button key={String(helpful)} type="button" className={s.toggle} aria-pressed={given === helpful} aria-disabled={busy} onClick={() => void rate(helpful)}>
            <span aria-hidden>{helpful ? "✓ " : "✕ "}</span>
            {helpful ? t.rating.yes : t.rating.no}
          </button>
        ))}
      </div>
      {given !== null && <p>{given ? t.rating.thanks : t.rating.thanksNo}</p>}
      {failed && <p className={s.problem}>{failed}</p>}
      <ReportLink ctx={ctx} subject={subject} excerpt={excerpt} />
    </div>
  );
}

export function ReportLink({ ctx, subject, excerpt }: { ctx: ViewContext; subject: Subject; excerpt?: Excerpt }) {
  if (!ctx.config.feedback) return null;
  return (
    <button type="button" className={s.link} onClick={() => ctx.go({ name: "report", subject, excerpt })}>
      {t.rating.report}
    </button>
  );
}

export function ReportForm({ ctx, subject, excerpt }: { ctx: ViewContext; subject: Subject; excerpt?: Excerpt }) {
  const id = JSON.stringify(subject);
  const [draft, setDraft] = useKept(ctx, `report:${id}`, { reason: "", note: "" });
  // Never remembered: including an excerpt is a fresh choice each time.
  const [include, setInclude] = useState(false);
  const { state, set, send, check, reset } = useSending(ctx, `reporting:${id}`);
  const [returned, setReturned] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (state.phase === "done") return <Receipt ctx={ctx} title={t.report.confirmed} text={t.report.confirmedText} state={state} onDone={() => { reset(); setDraft({ reason: "", note: "" }); }} />;
  if (state.phase === "unknown" || state.phase === "checking") return <Unknown ctx={ctx} state={state} check={check} reset={() => { setReturned(true); reset(); }} />;

  const about = subject.type === "guide" ? t.report.aboutGuide(subject.key, subject.version) : t.report.aboutAnswer;
  const reason = ctx.config.reportReasons.find((r) => r.id === draft.reason);
  if (state.phase !== "editing" && reason) {
    const sending = state.phase === "sending";
    return (
      <form
        className={s.stack}
        key="review"
        data-phase="review"
        onSubmit={(e) => {
          e.preventDefault();
          void send((token, key) => aletApi.report(token, key, { subject, category: draft.reason, note: draft.note.trim() || null, excerpt: include && excerpt ? excerpt : null, reportVersion: ctx.config.reportVersion ?? "" }));
        }}
      >
        <Title take>{t.report.reviewTitle}</Title>
        <p>{t.report.reviewText}</p>
        <Shown
          rows={[
            [t.report.about, about],
            [t.report.reason, reason.label],
            [t.report.note, draft.note.trim()],
            [t.report.question, include ? excerpt?.question : null],
            [t.report.answer, include ? excerpt?.answer : null],
          ]}
        />
        <Notice ctx={ctx} version={ctx.config.noticeVersion} />
        <Problem>{state.problem}</Problem>
        {state.elsewhere && <Fallback ctx={ctx} />}
        <div className={s.row}>
          <button type="submit" className={`${s.button} ${s.primary}`} aria-disabled={sending}>
            {sending ? t.send.sending : state.problem === t.send.notSaved ? t.send.again : t.report.submit}
          </button>
          {!sending && (
            <button type="button" className={s.button} onClick={() => { setReturned(true); set({ phase: "editing", problem: "" }); }}>
              {t.send.edit}
            </button>
          )}
        </div>
      </form>
    );
  }

  const review = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const wrong = !draft.reason ? t.report.needReason : looksLikeSecret(draft.note) ? t.request.secret : "";
    setError(wrong);
    if (wrong) {
      document.getElementById(draft.reason ? "alet-note" : "alet-reason-0")?.focus();
      return;
    }
    setBusy(true);
    try {
      set({ phase: "review", key: newKey(), token: await ctx.token(), problem: "" });
    } catch {
      set({ problem: t.send.failed });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form key="editing" onSubmit={(e) => void review(e)} className={s.stack} data-phase="editing">
      <Title take={Boolean(state.problem) || returned}>{t.report.title}</Title>
      <Problem>{state.problem}</Problem>
      <p>{t.report.text}</p>
      <fieldset className={s.choices} aria-describedby={error && !draft.reason ? "alet-form-problem" : undefined}>
        <legend>{t.report.reason}</legend>
        {ctx.config.reportReasons.map((r, i) => (
          <label key={r.id} className={s.check}>
            <input id={`alet-reason-${i}`} type="radio" name="alet-reason" checked={draft.reason === r.id} onChange={() => { setDraft({ ...draft, reason: r.id }); setError(""); }} />
            <span>{r.label}</span>
          </label>
        ))}
      </fieldset>
      {(draft.reason === "PRIVACY" || draft.reason === "UNSAFE") && (
        <div className={`${s.warning} ${s.stack}`} data-serious>
          <p>{t.report.serious}</p>
          <div className={s.row}>
            <button type="button" className={s.button} onClick={() => ctx.go({ name: "security" })}>
              {t.security.title}
            </button>
            <button type="button" className={s.button} onClick={() => ctx.go({ name: "privacy" })}>
              {t.answer.route.privacy.action}
            </button>
            {ctx.config.links.abuse && <Out link={ctx.config.links.abuse} />}
          </div>
        </div>
      )}
      <div className={s.field}>
        <label htmlFor="alet-note">
          {t.report.note}
          {t.request.optional}
        </label>
        <textarea id="alet-note" dir="auto" {...(error && draft.reason ? { "aria-invalid": true, "aria-describedby": "alet-form-problem" } : {})} rows={4} maxLength={1000} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
      </div>
      {excerpt && (
        <label className={s.check}>
          <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
          <span>
            {t.report.excerpt}
            <span className={s.muted} style={{ display: "block" }}>
              {t.report.excerptHint}
            </span>
          </span>
        </label>
      )}
      <p className={s.warning}>{t.report.warning}</p>
      <Problem>{error}</Problem>
      <button type="submit" className={`${s.button} ${s.primary}`} aria-disabled={busy}>
        {t.send.review}
      </button>
    </form>
  );
}

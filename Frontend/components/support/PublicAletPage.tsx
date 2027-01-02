"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api-client";
import {
  aletStaffApi,
  type AletBody,
  type AletKind,
  type AletOverview,
  type AletStatus,
  type AletVersion,
  type AletWording,
} from "@/lib/public-alet-staff-api";
import { BrandLoader } from "@/components/ui/BrandLoader";
import PublicAletInbox from "./PublicAletInbox";
import { RecordBody, RecordFields, fromBody, isRecord, localTime, toBody, type Fields } from "./PublicAletRecords";

const KIND: Record<AletKind, string> = {
  GUIDE: "Guide",
  CLAIM: "Trust statement",
  PLAN: "Plan and price",
  CAPABILITY: "Provider support",
  NOTICE: "Incident or maintenance",
  HEALTH: "Service status",
};
const SWITCH: Record<string, string> = {
  chat: "Whole chatbot",
  ai: "AI answers",
  feedback: "Ratings and reports",
  plans: "Plans screen",
  status: "Service status screen",
  moving: "Connect, move or host screen",
  problems: "Guided help screen",
  start: "Getting started screen",
  "form:support": "Support form",
  "form:security": "Security information form",
  "form:sales": "Sales form",
  "form:privacy": "Privacy request form",
};

const PILL: Record<AletStatus, string> = {
  DRAFT: "nu",
  REVIEW: "warn",
  APPROVED: "accent",
  PUBLISHED: "ok",
  SUPERSEDED: "nu",
  WITHDRAWN: "crit",
};
const LABEL: Record<AletStatus, string> = {
  DRAFT: "Draft",
  REVIEW: "In review",
  APPROVED: "Approved",
  PUBLISHED: "Published",
  SUPERSEDED: "Replaced",
  WITHDRAWN: "Withdrawn",
};

type Editing = { mode: "new" } | { mode: "edit" | "revise"; version: AletVersion };
type Asking = {
  title: string;
  button: string;
  /** Items that could take the place of one being withdrawn. */
  replacements?: Array<{ key: string; title: string }>;
  run: (reason: string, replacement: string | null) => Promise<unknown>;
};
const STANDING = { CONFIRMED: "Published as true", RESTRICTED: "Shared on request only", NOT_APPLICABLE: "Does not apply to Zoiko Mail" };
const inWords = (code: string) => code.replaceAll("_", " ");

function message(error: unknown): string {
  if (error instanceof ApiError && Array.isArray(error.details) && error.details.length) {
    return error.details.map((d) => `${d.path}: ${d.message}`).join("; ");
  }
  return error instanceof Error ? error.message : "Something went wrong";
}

const expired = (v: AletVersion) => v.expiresAt !== null && new Date(v.expiresAt) <= new Date();

/** Writing, reviewing and publishing what the public chatbot may say. */
export default function PublicAletPage() {
  const [data, setData] = useState<AletOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await aletStaffApi.overview());
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>, done: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
      setNotice(done);
      await load();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // The newest version of each item leads; older ones are listed inside it.
  const items = useMemo(() => {
    const byKey = new Map<string, AletVersion[]>();
    for (const v of data?.versions ?? []) byKey.set(v.content.key, [...(byKey.get(v.content.key) ?? []), v]);
    return Array.from(byKey.values());
  }, [data]);

  if (!data) {
    return error ? (
      <div className="notice" role="alert">
        <div>{error}</div>
        <button className="btn" onClick={() => void load()}>Try again</button>
      </div>
    ) : (
      <BrandLoader variant="panel" label="Loading public chatbot content" onRetry={load} />
    );
  }

  const stopped = data.switches.some((s) => s.key === "chat" && s.disabled);
  const live = data.enabledInSettings && !stopped;
  const open = data.versions.find((v) => v.id === selected) ?? null;

  return (
    <div data-testid="public-alet-page">
      {error && <div className="notice" role="alert" style={{ borderColor: "var(--crit)", background: "var(--crit-soft)" }}>{error}</div>}
      {notice && <div className="notice" role="status">{notice}</div>}

      <div className="card">
        <div className="hd">
          <h2>Public chatbot</h2>
          <span className={`pill ${live ? "ok" : "crit"}`}>{live ? "On" : "Off"}</span>
          <div className="sp">
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                setAsking({
                  title: stopped ? "Restart the public chatbot" : "Stop the public chatbot now",
                  button: stopped ? "Restart" : "Stop",
                  run: (reason) => aletStaffApi.setSwitch("chat", !stopped, reason),
                })
              }
            >
              {stopped ? "Restart chatbot" : "Stop chatbot"}
            </button>
          </div>
        </div>
        <div className="bd pad">
          {!data.enabledInSettings
            ? "It is turned off in this server's settings (PUBLIC_ALET_ENABLED)."
            : stopped
              ? "Staff stopped it. Visitors do not see it."
              : "Visitors see published items only. A change here takes effect straight away."}
        </div>
      </div>

      <div className="card" data-testid="alet-readiness">
        <div className="hd"><h2>What is on and what is missing</h2></div>
        <div className="tblwrap">
          <table>
            <thead><tr><th>Part</th><th>State</th><th>Detail</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.readiness.map((r) => {
                const off = data.switches.some((s) => s.key === r.label && s.disabled);
                return (
                  <tr key={r.label}>
                    <td>{SWITCH[r.label] ?? r.label}</td>
                    <td><span className={`pill ${r.ok ? "ok" : "warn"}`}>{r.ok ? "Ready" : "Needs attention"}</span></td>
                    <td>{r.detail}</td>
                    <td>
                      {r.label !== "chat" && data.features.includes(r.label) && (r.ok || off) && (
                        <button className="btn sm" disabled={busy} onClick={() => setAsking({
                          title: `${off ? "Restart" : "Stop"}: ${SWITCH[r.label]}`,
                          button: off ? "Restart" : "Stop",
                          run: (reason) => aletStaffApi.setSwitch(r.label, !off, reason),
                        })}>{off ? "Restart" : "Stop"}<span className="sr-only"> {SWITCH[r.label]}</span></button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card" data-testid="alet-usage">
        <div className="hd"><h2>Use in the last 30 days</h2></div>
        <div className="bd pad">
          {data.usage.on ? "Totals only. Nothing about any visitor is kept." : "Counting is off until Privacy approves it (PUBLIC_ALET_USAGE_COUNTS)."}
        </div>
        {data.usage.totals.some((u) => u.total > 0) && (
          <div className="tblwrap">
            <table>
              <thead><tr><th>What happened</th><th>Times</th></tr></thead>
              <tbody>
                {data.usage.totals.filter((u) => u.total > 0).map((u) => <tr key={u.event}><td>{inWords(u.event)}</td><td>{u.total}</td></tr>)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card" data-testid="alet-links">
        <div className="hd"><h2>Links visitors can be given</h2></div>
        <div className="tblwrap">
          <table>
            <thead><tr><th>Link</th><th>State</th><th>Last reason given</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.linkKeys.map((key) => {
                const set = data.switches.find((s) => s.key === `link:${key}`);
                const off = set?.disabled ?? false;
                return (
                  <tr key={key}>
                    <td>{inWords(key)}</td>
                    <td><span className={`pill ${off ? "crit" : "ok"}`}>{off ? "Stopped" : "Allowed"}</span></td>
                    <td>{set ? `${set.reason} (${new Date(set.updatedAt).toLocaleString()})` : "None"}</td>
                    <td>
                      <button className="btn sm" disabled={busy} onClick={() => setAsking({
                        title: `${off ? "Restart" : "Stop"} the link: ${inWords(key)}`,
                        button: off ? "Restart" : "Stop",
                        run: (reason) => aletStaffApi.setSwitch(`link:${key}`, !off, reason),
                      })}>{off ? "Restart" : "Stop"}<span className="sr-only"> the link {inWords(key)}</span></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="bd pad">A stopped link is left out everywhere at once. An allowed one is still shown only if this server has an address for it.</div>
      </div>

      {asking && (
        <ReasonForm
          asking={asking}
          busy={busy}
          onCancel={() => setAsking(null)}
          onSubmit={async (reason, replacement) => {
            if (await run(() => asking.run(reason, replacement), "Done")) setAsking(null);
          }}
        />
      )}

      {editing ? (
        <Editor
          key={editing.mode === "new" ? "new" : editing.version.id}
          editing={editing}
          data={data}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async (work) => {
            if (await run(work, "Saved as a draft")) setEditing(null);
          }}
        />
      ) : (
        <div className="card">
          <div className="hd">
            <h2>What visitors can be told</h2>
            <div className="sp">
              <button className="btn pri" onClick={() => setEditing({ mode: "new" })}>New item</button>
            </div>
          </div>
          <div className="tblwrap">
            <table>
              <thead>
                <tr><th>Title</th><th>Type</th><th>Topic</th><th>Status</th><th>Visitors see</th><th><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr><td colSpan={6}>Nothing yet. Add an item, or import the starter drafts with “npm run alet:import”.</td></tr>
                )}
                {items.map((versions) => {
                  const newest = versions[0]!;
                  const published = versions.find((v) => v.status === "PUBLISHED" && !expired(v));
                  const topic = data.topics[newest.content.kind].find((t) => t.id === newest.content.topic);
                  return (
                    <tr key={newest.content.key}>
                      <td><b>{newest.title}</b><div className="mo">{newest.content.key}</div></td>
                      <td>{KIND[newest.content.kind]}</td>
                      <td>{topic?.label ?? newest.content.topic}</td>
                      <td><span className={`pill ${PILL[newest.status]}`}>v{newest.version} {LABEL[newest.status]}</span></td>
                      <td>{published ? `v${published.version}${published.approvedByUserId ? "" : " (not reviewed)"}` : "Nothing"}</td>
                      <td>
                        {versions.filter((v) => v === newest || v === published || v.id === selected).map((v) => (
                          <button key={v.id} className="btn sm" onClick={() => setSelected(selected === v.id ? null : v.id)} aria-expanded={selected === v.id}>
                            {selected === v.id ? "Close" : `Open v${v.version}`}<span className="sr-only"> of {v.title}</span>
                          </button>
                        ))}
                        {versions.length > 1 && (
                          <select
                            aria-label={`Every version of ${newest.title}`}
                            style={{ width: "auto" }}
                            value=""
                            onChange={(e) => setSelected(e.target.value)}
                          >
                            <option value="">Every version</option>
                            {versions.map((v) => <option key={v.id} value={v.id}>v{v.version} {LABEL[v.status]}</option>)}
                          </select>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {open && !editing && (
        <div className="card" data-testid="alet-version">
          <div className="hd">
            <h2>{open.title}</h2>
            <span className={`pill ${PILL[open.status]}`}>v{open.version} {LABEL[open.status]}</span>
            <div className="sp">
              {open.status === "DRAFT" && (
                <>
                  <button className="btn" disabled={busy} onClick={() => setEditing({ mode: "edit", version: open })}>Edit</button>
                  <button className="btn pri" disabled={busy} onClick={() => void run(() => aletStaffApi.act(open.id, "submit"), "Sent for review")}>Send for review</button>
                </>
              )}
              {open.status === "REVIEW" && (
                <>
                  <button className="btn" disabled={busy} onClick={() => setAsking({ title: `Send “${open.title}” back`, button: "Send back", run: (r) => aletStaffApi.sendBack(open.id, r) })}>Send back</button>
                  <button className="btn pri" disabled={busy} onClick={() => void run(() => aletStaffApi.act(open.id, "approve"), "Approved. It is not public until it is published")}>Approve</button>
                </>
              )}
              {open.status === "APPROVED" && (
                <button className="btn pri" disabled={busy} onClick={() => void run(() => aletStaffApi.act(open.id, "publish"), "Published. Visitors can see it now")}>Publish</button>
              )}
              {(open.status === "APPROVED" || open.status === "PUBLISHED" || (open.status === "SUPERSEDED" && open.content.kind === "NOTICE")) && (
                <button className="btn" disabled={busy} onClick={() => setAsking({ title: `Withdraw “${open.title}”`, button: "Withdraw",
                  replacements: open.status === "PUBLISHED"
                    ? data.versions.filter((v) => v.status === "PUBLISHED" && v.content.kind === open.content.kind && v.content.key !== open.content.key).map((v) => ({ key: v.content.key, title: v.title }))
                    : [],
                  run: (r, replacement) => aletStaffApi.withdraw(open.id, r, replacement) })}>Withdraw</button>
              )}
              {["PUBLISHED", "WITHDRAWN", "SUPERSEDED"].includes(open.status) && (
                <button className="btn" disabled={busy} onClick={() => setEditing({ mode: "revise", version: open })}>Write new version</button>
              )}
            </div>
          </div>
          <div className="bd pad">
            <p>{open.summary}</p>
            {isRecord(open.content.kind) ? (
              <RecordBody kind={open.content.kind} topic={open.content.topic} data={data} body={open.body as Record<string, unknown>} />
            ) : (
              <ArticleBody body={open.body as AletBody} />
            )}
            <p><b>Responsible (staff only):</b> {open.owner ?? "nobody named yet, so it can’t be sent for review"}</p>
            {open.requires && <p><b>Depends on:</b> {inWords(open.requires)}</p>}
            <p><b>Evidence (staff only):</b> {open.evidence}</p>
            <p><b>Review by:</b> {open.expiresAt ? new Date(open.expiresAt).toLocaleString() : "no date set"}{expired(open) ? " (passed, so hidden from visitors)" : ""}</p>
            {open.withdrawalReason && <p><b>Withdrawn because:</b> {open.withdrawalReason}{open.replacementKey ? ` (replaced by ${open.replacementKey})` : ""}</p>}
            {open.status === "REVIEW" && <p>Approval needs a super admin who did not write or submit this version.</p>}
          </div>
        </div>
      )}

      <PublicAletInbox />

      <div className="card">
        <div className="hd"><h2>Recent changes</h2></div>
        <div className="tblwrap">
          <table>
            <thead><tr><th>When</th><th>Change</th><th>Item</th><th>Reason</th><th>Who</th></tr></thead>
            <tbody>
              {data.audits.slice(0, 15).map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.createdAt).toLocaleString()}</td>
                  <td>{a.eventType.toLowerCase().replaceAll("_", " ")}</td>
                  <td className="mo">{a.contentKey ?? "—"}{a.version ? ` v${a.version}` : ""}</td>
                  <td>{a.reason ?? "—"}</td>
                  <td>{a.actor ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ArticleBody({ body }: { body: AletBody }) {
  return (
    <>
      {body.standing && body.standing !== "CONFIRMED" && <p><b>Standing:</b> {STANDING[body.standing]}</p>}
      {body.appliesTo && <p><b>Applies to:</b> {body.appliesTo}</p>}
      {body.warning && <p><b>Important:</b> {body.warning}</p>}
      {body.background.map((p) => <p key={p}><b>In general:</b> {p}</p>)}
      {body.paragraphs.map((p) => <p key={p}>{p}</p>)}
      {body.steps.length > 0 && <ol style={{ paddingLeft: 20, listStyle: "decimal" }}>{body.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
      <p><b>Links:</b> {body.linkKeys.join(", ") || "none"}</p>
      <p><b>Other search words:</b> {body.aliases.join(", ") || "none"}</p>
    </>
  );
}

function ReasonForm({ asking, busy, onCancel, onSubmit }: { asking: Asking; busy: boolean; onCancel: () => void; onSubmit: (reason: string, replacement: string | null) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [replacement, setReplacement] = useState("");
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(reason, replacement || null);
      }}
    >
      <div className="hd"><h2>{asking.title}</h2></div>
      <div className="bd pad">
        <div className="field">
          <label htmlFor="alet-reason">Reason (kept in the change history)</label>
          <input id="alet-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={500} required autoFocus />
        </div>
        {asking.replacements && asking.replacements.length > 0 && (
          <div className="field">
            <label htmlFor="alet-replacement">Send visitors to this instead (optional)</label>
            <select id="alet-replacement" value={replacement} onChange={(e) => setReplacement(e.target.value)}>
              <option value="">Nothing</option>
              {asking.replacements.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
            </select>
          </div>
        )}
        <button className="btn pri" type="submit" disabled={busy}>{asking.button}</button>{" "}
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
const paragraphs = (text: string) => text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);

function Editor({ editing, data, busy, onCancel, onSave }: {
  editing: Editing;
  data: AletOverview;
  busy: boolean;
  onCancel: () => void;
  onSave: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const from = editing.mode === "new" ? null : editing.version;
  const [key, setKey] = useState("");
  const [kind, setKind] = useState<AletKind>(from?.content.kind ?? "GUIDE");
  const [topic, setTopic] = useState(from?.content.topic ?? data.topics.GUIDE[0]!.id);
  // These must expire by a time, not just a day.
  const timed = kind === "NOTICE" || kind === "HEALTH";
  const [title, setTitle] = useState(from?.title ?? "");
  const [summary, setSummary] = useState(from?.summary ?? "");
  const body = from && !isRecord(from.content.kind) ? (from.body as AletBody) : null;
  const [fields, setFields] = useState<Fields>(from && isRecord(from.content.kind) ? fromBody(from.content.kind, from.body as Record<string, unknown>) : {});
  const [text, setText] = useState(body?.paragraphs.join("\n\n") ?? "");
  const [background, setBackground] = useState(body?.background.join("\n\n") ?? "");
  const [steps, setSteps] = useState(body?.steps.join("\n") ?? "");
  const [warning, setWarning] = useState(body?.warning ?? "");
  const [aliases, setAliases] = useState(body?.aliases.join(", ") ?? "");
  const [linkKeys, setLinkKeys] = useState<string[]>(body?.linkKeys ?? []);
  const [appliesTo, setAppliesTo] = useState(body?.appliesTo ?? "");
  const [standing, setStanding] = useState<NonNullable<AletBody["standing"]>>(body?.standing ?? "CONFIRMED");
  const [owner, setOwner] = useState(from?.owner ?? "");
  const [requires, setRequires] = useState(from?.requires ?? "");
  const [evidence, setEvidence] = useState(from?.evidence ?? "");
  const [reviewBy, setReviewBy] = useState(from?.expiresAt ? (from.content.kind === "NOTICE" || from.content.kind === "HEALTH" ? localTime(from.expiresAt) : from.expiresAt.slice(0, 10)) : "");

  const save = (event: FormEvent) => {
    event.preventDefault();
    const wording: AletWording = {
      title,
      summary,
      evidence,
      owner: owner.trim() || null,
      requires: requires || null,
      expiresAt: reviewBy ? new Date(timed ? reviewBy : `${reviewBy}T00:00:00Z`).toISOString() : null,
      body: isRecord(kind) ? toBody(kind, fields) : {
        paragraphs: paragraphs(text),
        background: paragraphs(background),
        steps: lines(steps),
        warning: warning.trim() || null,
        linkKeys,
        aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean),
        ...(kind === "CLAIM" ? { appliesTo: appliesTo.trim() || null, standing } : {}),
      },
    };
    void onSave(() =>
      editing.mode === "new"
        ? aletStaffApi.create({ key, kind, topic, ...wording })
        : editing.mode === "edit"
          ? aletStaffApi.edit(editing.version.id, wording)
          : aletStaffApi.revise(editing.version.id, wording)
    );
  };

  return (
    <form className="card" onSubmit={save} data-testid="alet-editor">
      <div className="hd"><h2>{editing.mode === "new" ? "New item" : editing.mode === "edit" ? "Edit draft" : `New version of “${from!.title}”`}</h2></div>
      <div className="bd pad">
        <p style={{ marginBottom: 12 }}>Plain text only. Write what is true in production today, and say in Evidence how you know.</p>
        {editing.mode === "new" && (
          <>
            <div className="field">
              <label htmlFor="alet-kind">Type</label>
              <select id="alet-kind" value={kind} onChange={(e) => {
                const next = e.target.value as AletKind;
                setKind(next);
                setTopic(data.topics[next][0]!.id);
                setFields({});
                setReviewBy("");
                if (next === "HEALTH") setKey("service-health");
              }}>
                {(Object.keys(KIND) as AletKind[]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="alet-topic">Topic</label>
              <select id="alet-topic" value={topic} onChange={(e) => setTopic(e.target.value)}>
                {data.topics[kind].map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="alet-key">Permanent key (lowercase words joined by hyphens{kind === "CAPABILITY" ? "; the topic and provider, such as connect-gmail" : ""})</label>
              <input id="alet-key" value={key} onChange={(e) => setKey(e.target.value)} required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} />
            </div>
          </>
        )}
        <div className="field"><label htmlFor="alet-title">Title</label><input id="alet-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={140} /></div>
        <div className="field"><label htmlFor="alet-summary">Summary</label><input id="alet-summary" value={summary} onChange={(e) => setSummary(e.target.value)} required maxLength={300} /></div>
        {isRecord(kind) ? <RecordFields kind={kind} topic={topic} data={data} value={fields} onChange={setFields} /> : <>
        {kind === "CLAIM" && (
          <>
            <div className="field">
              <label htmlFor="alet-standing">How it stands</label>
              <select id="alet-standing" value={standing} onChange={(e) => setStanding(e.target.value as typeof standing)}>
                {Object.entries(STANDING).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="alet-applies">Limited to which plan, region or edition (optional)</label><input id="alet-applies" value={appliesTo} onChange={(e) => setAppliesTo(e.target.value)} maxLength={200} /></div>
          </>
        )}
        <div className="field"><label htmlFor="alet-text">Text (blank line between paragraphs)</label><textarea id="alet-text" value={text} onChange={(e) => setText(e.target.value)} /></div>
        <div className="field"><label htmlFor="alet-steps">Steps (one per line)</label><textarea id="alet-steps" value={steps} onChange={(e) => setSteps(e.target.value)} /></div>
        <div className="field"><label htmlFor="alet-background">General background, shown apart from what Zoiko Mail does (optional)</label><textarea id="alet-background" value={background} onChange={(e) => setBackground(e.target.value)} /></div>
        <div className="field"><label htmlFor="alet-warning">Important notice (optional)</label><input id="alet-warning" value={warning} onChange={(e) => setWarning(e.target.value)} maxLength={600} /></div>
        <div className="field"><label htmlFor="alet-aliases">Other words people search for, separated by commas</label><input id="alet-aliases" value={aliases} onChange={(e) => setAliases(e.target.value)} /></div>
        <fieldset className="field" style={{ border: 0, padding: 0 }}>
          <legend>Links to show (up to 4)</legend>
          {data.linkKeys.map((k) => (
            <label key={k} style={{ display: "inline-flex", gap: 6, marginRight: 14 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={linkKeys.includes(k)} onChange={(e) => setLinkKeys(e.target.checked ? [...linkKeys, k] : linkKeys.filter((x) => x !== k))} />
              {k.replaceAll("_", " ")}
            </label>
          ))}
        </fieldset>
        </>}
        <div className="field"><label htmlFor="alet-owner">Team or person who keeps this true (needed before review, never shown to visitors)</label><input id="alet-owner" value={owner} onChange={(e) => setOwner(e.target.value)} minLength={2} maxLength={120} /></div>
        <div className="field">
          <label htmlFor="alet-requires">Feature it depends on (optional)</label>
          <select id="alet-requires" value={requires} onChange={(e) => setRequires(e.target.value)}>
            <option value="">None</option>
            {data.capabilities.map((c) => <option key={c} value={c}>{inWords(c)}</option>)}
          </select>
        </div>
        <div className="field"><label htmlFor="alet-evidence">Evidence (never shown to visitors)</label><textarea id="alet-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} required minLength={10} maxLength={2000} /></div>
        <div className="field"><label htmlFor="alet-review">{timed ? `Hide after (${kind === "HEALTH" ? "within 24 hours" : "within 60 days"})` : `Review by (hidden from visitors after this date${kind === "GUIDE" ? "" : "; needed before approval"})`}</label><input id="alet-review" type={timed ? "datetime-local" : "date"} required={timed} value={reviewBy} onChange={(e) => setReviewBy(e.target.value)} /></div>
        <button className="btn pri" type="submit" disabled={busy}>Save draft</button>{" "}
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

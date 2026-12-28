"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api-client";
import {
  aletStaffApi,
  type AletKind,
  type AletOverview,
  type AletStatus,
  type AletVersion,
  type AletWording,
} from "@/lib/public-alet-staff-api";
import { BrandLoader } from "@/components/ui/BrandLoader";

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
type Asking = { title: string; button: string; run: (reason: string) => Promise<unknown> };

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

      {asking && (
        <ReasonForm
          asking={asking}
          busy={busy}
          onCancel={() => setAsking(null)}
          onSubmit={async (reason) => {
            if (await run(() => asking.run(reason), "Done")) setAsking(null);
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
            <h2>Guides and trust statements</h2>
            <div className="sp">
              <button className="btn pri" onClick={() => setEditing({ mode: "new" })}>New item</button>
            </div>
          </div>
          <div className="tblwrap">
            <table>
              <thead>
                <tr><th>Title</th><th>Type</th><th>Topic</th><th>Status</th><th>Visitors see</th><th /></tr>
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
                      <td>{newest.content.kind === "GUIDE" ? "Guide" : "Trust statement"}</td>
                      <td>{topic?.label ?? newest.content.topic}</td>
                      <td><span className={`pill ${PILL[newest.status]}`}>v{newest.version} {LABEL[newest.status]}</span></td>
                      <td>{published ? `v${published.version}${published.approvedByUserId ? "" : " (not reviewed)"}` : "Nothing"}</td>
                      <td>
                        {versions.filter((v) => v === newest || v === published).map((v) => (
                          <button key={v.id} className="btn sm" onClick={() => setSelected(selected === v.id ? null : v.id)} aria-expanded={selected === v.id}>
                            {selected === v.id ? "Close" : `Open v${v.version}`}<span className="sr-only"> of {v.title}</span>
                          </button>
                        ))}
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
                  <button className="btn" disabled={busy} onClick={() => setAsking({ title: `Send “${open.title}” back`, button: "Send back", run: (r) => aletStaffApi.actWithReason(open.id, "send-back", r) })}>Send back</button>
                  <button className="btn pri" disabled={busy} onClick={() => void run(() => aletStaffApi.act(open.id, "approve"), "Approved. It is not public until it is published")}>Approve</button>
                </>
              )}
              {open.status === "APPROVED" && (
                <button className="btn pri" disabled={busy} onClick={() => void run(() => aletStaffApi.act(open.id, "publish"), "Published. Visitors can see it now")}>Publish</button>
              )}
              {(open.status === "APPROVED" || open.status === "PUBLISHED") && (
                <button className="btn" disabled={busy} onClick={() => setAsking({ title: `Withdraw “${open.title}”`, button: "Withdraw", run: (r) => aletStaffApi.actWithReason(open.id, "withdraw", r) })}>Withdraw</button>
              )}
              {["PUBLISHED", "WITHDRAWN", "SUPERSEDED"].includes(open.status) && (
                <button className="btn" disabled={busy} onClick={() => setEditing({ mode: "revise", version: open })}>Write new version</button>
              )}
            </div>
          </div>
          <div className="bd pad">
            <p>{open.summary}</p>
            {open.body.warning && <p><b>Important:</b> {open.body.warning}</p>}
            {open.body.background.map((p) => <p key={p}><b>In general:</b> {p}</p>)}
            {open.body.paragraphs.map((p) => <p key={p}>{p}</p>)}
            {open.body.steps.length > 0 && <ol style={{ paddingLeft: 20, listStyle: "decimal" }}>{open.body.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
            <p><b>Links:</b> {open.body.linkKeys.join(", ") || "none"}</p>
            <p><b>Other search words:</b> {open.body.aliases.join(", ") || "none"}</p>
            <p><b>Evidence (staff only):</b> {open.evidence}</p>
            <p><b>Review by:</b> {open.expiresAt ? new Date(open.expiresAt).toLocaleDateString() : "no date set"}{expired(open) ? " (passed, so hidden from visitors)" : ""}</p>
            {open.withdrawalReason && <p><b>Withdrawn because:</b> {open.withdrawalReason}</p>}
            {open.status === "REVIEW" && <p>Approval needs a super admin who did not write or submit this version.</p>}
          </div>
        </div>
      )}

      <div className="card">
        <div className="hd"><h2>Recent changes</h2></div>
        <div className="tblwrap">
          <table>
            <thead><tr><th>When</th><th>Change</th><th>Item</th><th>Reason</th></tr></thead>
            <tbody>
              {data.audits.slice(0, 15).map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.createdAt).toLocaleString()}</td>
                  <td>{a.eventType.toLowerCase().replaceAll("_", " ")}</td>
                  <td className="mo">{a.contentKey ?? "—"}{a.version ? ` v${a.version}` : ""}</td>
                  <td>{a.reason ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ReasonForm({ asking, busy, onCancel, onSubmit }: { asking: Asking; busy: boolean; onCancel: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(reason);
      }}
    >
      <div className="hd"><h2>{asking.title}</h2></div>
      <div className="bd pad">
        <div className="field">
          <label htmlFor="alet-reason">Reason (kept in the change history)</label>
          <input id="alet-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={500} required autoFocus />
        </div>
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
  const [kind, setKind] = useState<AletKind>("GUIDE");
  const [topic, setTopic] = useState(data.topics.GUIDE[0]!.id);
  const [title, setTitle] = useState(from?.title ?? "");
  const [summary, setSummary] = useState(from?.summary ?? "");
  const [text, setText] = useState(from?.body.paragraphs.join("\n\n") ?? "");
  const [background, setBackground] = useState(from?.body.background.join("\n\n") ?? "");
  const [steps, setSteps] = useState(from?.body.steps.join("\n") ?? "");
  const [warning, setWarning] = useState(from?.body.warning ?? "");
  const [aliases, setAliases] = useState(from?.body.aliases.join(", ") ?? "");
  const [linkKeys, setLinkKeys] = useState<string[]>(from?.body.linkKeys ?? []);
  const [evidence, setEvidence] = useState(from?.evidence ?? "");
  const [reviewBy, setReviewBy] = useState(from?.expiresAt?.slice(0, 10) ?? "");

  const save = (event: FormEvent) => {
    event.preventDefault();
    const wording: AletWording = {
      title,
      summary,
      evidence,
      expiresAt: reviewBy ? new Date(`${reviewBy}T00:00:00Z`).toISOString() : null,
      body: {
        paragraphs: paragraphs(text),
        background: paragraphs(background),
        steps: lines(steps),
        warning: warning.trim() || null,
        linkKeys,
        aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean),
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
              }}>
                <option value="GUIDE">Guide</option>
                <option value="CLAIM">Trust statement</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="alet-topic">Topic</label>
              <select id="alet-topic" value={topic} onChange={(e) => setTopic(e.target.value)}>
                {data.topics[kind].map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="alet-key">Permanent key (lowercase words joined by hyphens)</label>
              <input id="alet-key" value={key} onChange={(e) => setKey(e.target.value)} required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} />
            </div>
          </>
        )}
        <div className="field"><label htmlFor="alet-title">Title</label><input id="alet-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={140} /></div>
        <div className="field"><label htmlFor="alet-summary">Summary</label><input id="alet-summary" value={summary} onChange={(e) => setSummary(e.target.value)} required maxLength={300} /></div>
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
        <div className="field"><label htmlFor="alet-evidence">Evidence (never shown to visitors)</label><textarea id="alet-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} required minLength={10} maxLength={2000} /></div>
        <div className="field"><label htmlFor="alet-review">Review by (hidden from visitors after this date)</label><input id="alet-review" type="date" value={reviewBy} onChange={(e) => setReviewBy(e.target.value)} /></div>
        <button className="btn pri" type="submit" disabled={busy}>Save draft</button>{" "}
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

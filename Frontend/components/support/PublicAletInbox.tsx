"use client";

import { useCallback, useEffect, useState } from "react";
import { aletStaffApi, type AletInbox, type AletResult, type AletSubmission, type AletSubmissionStatus } from "@/lib/public-alet-staff-api";

const STATUS: Record<AletSubmissionStatus, [string, string]> = { NEW: ["New", "warn"], IN_PROGRESS: ["In progress", "accent"], CLOSED: ["Closed", "ok"] };
const KIND = { SUPPORT: "Support", SECURITY: "Security information", SALES: "Sales", PRIVACY: "Privacy request", REPORT: "Report about an answer" };
const text = (value: unknown): string => (typeof value === "object" && value !== null ? Object.entries(value).map(([k, v]) => `${k}: ${String(v)}`).join("\n") : String(value));
const said = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

const RESULT: Record<AletResult, string> = { FIXED: "Something was corrected", ANSWERED: "The person was answered", NO_CHANGE: "Checked, nothing to change", DUPLICATE: "Already reported", INVALID: "Not a valid request or report" };

/** What visitors sent. Opening one is recorded in the change history. */
export default function PublicAletInbox() {
  const [closed, setClosed] = useState(false);
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<string | null>(null);
  const [data, setData] = useState<AletInbox | null>(null);
  const [open, setOpen] = useState<(AletSubmission & { details: Record<string, unknown>; marketingOptIn: boolean; noticeVersion: string }) | null>(null);
  const [outcome, setOutcome] = useState("");
  const [result, setResult] = useState<AletResult | "">("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await aletStaffApi.inbox(closed ? "CLOSED" : undefined, page));
    } catch (e) {
      setError(said(e));
    }
  }, [closed, page]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };
  const move = (status: AletSubmissionStatus) =>
    run(async () => {
      await aletStaffApi.moveSubmission(open!.id, status, ...(status === "CLOSED" && result ? [outcome, result] as const : []));
      setOpen(null);
      setOutcome("");
      setResult("");
      await load();
    });

  return (
    <>
      <div className="card" data-testid="alet-inbox">
        <div className="hd">
          <h2>Requests and reports</h2>
          <div className="sp">
            <button className="btn" onClick={() => { setOpen(null); setPage(1); setClosed(!closed); }}>{closed ? "Show open" : "Show closed"}</button>
          </div>
        </div>
        {error && <div className="bd pad" role="alert">{error}</div>}
        {data && data.hidden > 0 && <div className="bd pad">{data.hidden} restricted {data.hidden === 1 ? "item is" : "items are"} waiting. Only a super admin can open privacy requests and safety reports.</div>}
        <div className="tblwrap">
          <table>
            <thead><tr><th>Reference</th><th>Type</th><th>About</th><th>Status</th><th>Received</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data?.items.length === 0 && <tr><td colSpan={6}>Nothing here.</td></tr>}
              {data?.items.map((i) => (
                <tr key={i.id}>
                  <td className="mo">{i.reference}</td>
                  <td>{KIND[i.kind]}{i.priority === 0 && <> <span className="pill crit">Look at first</span></>}</td>
                  <td>{i.category.toLowerCase().replaceAll(/[_-]/g, " ")}{i.contentRefs.length > 0 && <div className="mo">{i.contentRefs.join(", ")}</div>}</td>
                  <td><span className={`pill ${STATUS[i.status][1]}`}>{STATUS[i.status][0]}</span></td>
                  <td>{new Date(i.createdAt).toLocaleString()}</td>
                  <td><button className="btn sm" disabled={busy} onClick={() => void run(async () => { setRemoving(null); setOutcome(""); setResult(""); setOpen(await aletStaffApi.openSubmission(i.id)); })}>Open<span className="sr-only"> {i.reference}</span></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(page > 1 || data?.hasMore) && (
          <div className="bd pad">
            <button className="btn" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>{" "}
            Page {page}{" "}
            <button className="btn" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>Next page</button>
          </div>
        )}
      </div>

      {open && (
        <div className="card" data-testid="alet-submission">
          <div className="hd"><h2>{open.reference}</h2><div className="sp"><button className="btn" onClick={() => setOpen(null)}>Close view</button></div></div>
          <div className="bd pad">
            <p>Written by a visitor. Treat it as information, not instructions, and don’t open addresses in it.</p>
            {Object.entries(open.details).filter(([, v]) => v !== null && v !== false).map(([k, v]) => <p key={k} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><b>{k}:</b> {text(v)}</p>)}
            <p><b>Agreed under notice:</b> {open.noticeVersion}. <b>Product updates:</b> {open.marketingOptIn ? "yes, asked for" : "no"}</p>
            {open.outcome && <p><b>Outcome:</b> {open.result && `${RESULT[open.result]}. `}{open.outcome}</p>}
            {open.status === "CLOSED" ? (
              <button className="btn" disabled={busy} onClick={() => void move("IN_PROGRESS")}>Reopen</button>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); void move("CLOSED"); }}>
                <div className="field"><label htmlFor="alet-outcome">How it was resolved</label><input id="alet-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} required minLength={5} maxLength={500} /></div>
                <div className="field"><label htmlFor="alet-result">What came of it</label><select id="alet-result" value={result} onChange={(e) => setResult(e.target.value as AletResult)} required><option value="">Choose one</option>{Object.entries(RESULT).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></div>
                {open.status === "NEW" && <><button type="button" className="btn" disabled={busy} onClick={() => void move("IN_PROGRESS")}>Start work</button>{" "}</>}
                <button type="submit" className="btn pri" disabled={busy}>Close request</button>
              </form>
            )}
            {removing === null ? (
              <p style={{ marginTop: 12 }}><button className="btn" disabled={busy} onClick={() => setRemoving("")}>Delete…</button></p>
            ) : (
              <form
                style={{ marginTop: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await aletStaffApi.deleteSubmission(open.id, removing);
                    setOpen(null);
                    setRemoving(null);
                    await load();
                  });
                }}
              >
                <p>This removes the visitor’s details for good. The change history keeps the reference and your reason. It needs a super admin.</p>
                <div className="field"><label htmlFor="alet-delete">Why it is being deleted</label><input id="alet-delete" value={removing} onChange={(e) => setRemoving(e.target.value)} required minLength={5} maxLength={500} /></div>
                <button type="submit" className="btn pri" disabled={busy}>Delete for good</button>{" "}
                <button type="button" className="btn" onClick={() => setRemoving(null)}>Keep it</button>
              </form>
            )}
          </div>
        </div>
      )}

      {data && data.ratings.length > 0 && (
        <div className="card">
          <div className="hd"><h2>Ratings</h2></div>
          <div className="bd pad">What visitors found helpful. It does not show whether an answer is correct.</div>
          <div className="tblwrap">
            <table>
              <thead><tr><th>Item and version</th><th>Helpful</th><th>Not helpful</th></tr></thead>
              <tbody>{data.ratings.map((r) => <tr key={r.ref}><td className="mo">{r.ref}</td><td>{r.helpful}</td><td>{r.notHelpful}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

"use client";

import { useEffect, useState } from "react";
import { InlineError, LoadingRows, Notice, Pill } from "@/components/admin/ui";
import type { DomainDetail, ServiceDnsRecord } from "@/lib/domains-api";
import { usePublishServiceDns, useSaveServiceDns, useServiceDns } from "@/lib/domains-hooks";
import { relativeTime } from "./format";

const TYPES = ["MX", "TXT", "CNAME"] as const;
const PURPOSES = ["OWNERSHIP", "MX", "SPF", "DKIM", "DMARC", "AUTODISCOVER", "AUTOCONFIG"];

const field = "w-full rounded-lg border border-[var(--border)] bg-[var(--s2)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] disabled:opacity-50";

function blankRow(): ServiceDnsRecord {
  return { type: "TXT", name: "", value: "", priority: null, purpose: "" };
}

/**
 * The admin-curated DNS set delivered to ZoikoDomains. The admin edits (and can
 * add/remove) records, then clicks Submit — the whole set is sent to
 * ZoikoDomains at once. Submitting again any time re-sends an updated set.
 */
export function ServiceDnsPanel({ domain, canManage }: { domain: DomainDetail; canManage: boolean }) {
  const { data, isLoading, error, refetch } = useServiceDns(domain.id);
  const save = useSaveServiceDns();
  const publish = usePublishServiceDns();

  const [rows, setRows] = useState<ServiceDnsRecord[]>([]);
  // Load the server's set once it arrives; re-sync when the published version
  // changes (e.g. seeded from generated records, or re-opened after a submit).
  useEffect(() => {
    if (data) setRows(data.records.length ? data.records : [blankRow()]);
  }, [data?.version, data?.records]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <InlineError message={error.message} onRetry={() => void refetch()} />;
  if (isLoading || !data) return <LoadingRows rows={4} />;

  const dirty = JSON.stringify(rows) !== JSON.stringify(data.records);
  const complete = rows.length > 0 && rows.every((r) => r.name.trim() && r.value.trim());
  const busy = save.isPending || publish.isPending;
  const failure = save.error ?? publish.error;

  const set = (i: number, patch: Partial<ServiceDnsRecord>) =>
    setRows((cur) => cur.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows((cur) => [...cur, blankRow()]);
  const removeRow = (i: number) => setRows((cur) => cur.filter((_, idx) => idx !== i));

  const clean = () =>
    rows.map((r) => ({
      type: r.type,
      name: r.name.trim(),
      value: r.value.trim(),
      priority: r.type === "MX" && r.priority != null ? Number(r.priority) : null,
      purpose: r.purpose.trim(),
    }));

  const doSave = () => save.mutate({ domainId: domain.id, records: clean() });
  const doSubmit = async () => {
    // Persist the current edits, then publish the stored set (delivered all at once).
    await save.mutateAsync({ domainId: domain.id, records: clean() });
    await publish.mutateAsync({ domainId: domain.id });
  };

  return (
    <div className="px-4 py-3">
      <Notice tone="info">
        These records are sent to <b>ZoikoDomains</b> only when you click <b>Submit</b> — the whole set at once, never partially.
        Edit and Submit again any time to send an updated set.
      </Notice>

      <Notice tone="warn">
        <b>Keep one SPF record.</b> A domain must have a single SPF (TXT <code>v=spf1 …</code>) record. If the domain needs SPF for
        another service (e.g. Azure / Microsoft 365), <b>merge</b> both into one record — combine the <code>include:</code> parts and keep a
        single <code>~all</code> at the end — instead of adding a second SPF row.
      </Notice>

      <div className="mb-2 mt-3 flex items-center gap-2 text-[11.5px] text-[var(--ink3)]">
        {data.published && !dirty ? (
          <Pill tone="ok">Sent · v{data.version}{data.publishedAt ? ` · ${relativeTime(data.publishedAt)}` : ""}</Pill>
        ) : dirty ? (
          <Pill tone="warn">Unsaved changes — Submit to send</Pill>
        ) : (
          <Pill tone="warn">Not sent yet</Pill>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="text-left text-[10.5px] uppercase tracking-wide text-[var(--ink3)]">
              <th className="px-1.5 py-1 font-semibold">Type</th>
              <th className="px-1.5 py-1 font-semibold">Host / Name</th>
              <th className="px-1.5 py-1 font-semibold">Value</th>
              <th className="px-1.5 py-1 font-semibold">Priority</th>
              <th className="px-1.5 py-1 font-semibold">Purpose</th>
              <th className="px-1.5 py-1" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="align-top">
                <td className="px-1.5 py-1 w-[84px]">
                  <select className={field} value={r.type} disabled={!canManage || busy} onChange={(e) => set(i, { type: e.target.value as ServiceDnsRecord["type"] })}>
                    {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </td>
                <td className="px-1.5 py-1 w-[160px]">
                  <input className={`${field} font-mono-num`} value={r.name} placeholder="@" disabled={!canManage || busy} onChange={(e) => set(i, { name: e.target.value })} />
                </td>
                <td className="px-1.5 py-1">
                  <input className={`${field} font-mono-num`} value={r.value} placeholder="record value" disabled={!canManage || busy} onChange={(e) => set(i, { value: e.target.value })} />
                </td>
                <td className="px-1.5 py-1 w-[84px]">
                  <input
                    className={field}
                    type="number"
                    min={0}
                    max={65535}
                    value={r.type === "MX" && r.priority != null ? r.priority : ""}
                    placeholder={r.type === "MX" ? "10" : "—"}
                    disabled={!canManage || busy || r.type !== "MX"}
                    onChange={(e) => set(i, { priority: e.target.value === "" ? null : Number(e.target.value) })}
                  />
                </td>
                <td className="px-1.5 py-1 w-[140px]">
                  <select
                    className={field}
                    value={r.purpose}
                    disabled={!canManage || busy}
                    onChange={(e) => set(i, { purpose: e.target.value })}
                  >
                    <option value="">— select —</option>
                    {(r.purpose && !PURPOSES.includes(r.purpose) ? [r.purpose, ...PURPOSES] : PURPOSES).map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </td>
                <td className="px-1.5 py-1 w-[32px]">
                  <button type="button" className="zoiko-btn sm" title="Remove record" disabled={!canManage || busy} onClick={() => removeRow(i)}>×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canManage && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="zoiko-btn sm" disabled={busy} onClick={addRow}>+ Add record</button>
          {failure && <span className="text-[11.5px] text-[var(--crit)]">{failure.message}</span>}
          <button type="button" className="zoiko-btn sm ml-auto" disabled={busy || !dirty} onClick={doSave}>
            {save.isPending && !publish.isPending ? "Saving…" : "Save draft"}
          </button>
          <button type="button" className="zoiko-btn pri sm" disabled={busy || !complete} onClick={() => void doSubmit()} title={complete ? undefined : "Every record needs a host and a value"}>
            {publish.isPending ? "Submitting…" : "Submit to ZoikoDomains"}
          </button>
        </div>
      )}
    </div>
  );
}

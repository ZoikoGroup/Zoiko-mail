"use client";

import { Pill } from "@/components/admin/ui";
import type { DnsRecord, DomainDetail } from "@/lib/domains-api";
import { CopyButton } from "./CopyButton";
import { PURPOSE_LABEL } from "./format";

/**
 * What this domain still needs, and nothing else.
 *
 * The full record list mixes records that already pass with the ones that do
 * not, so an owner had to work out for themselves which of six rows to act
 * on. This lists only the outstanding ones, each with the verb that applies
 * — add a record that is not there, change one with the wrong value, fix a
 * conflict — and this domain's exact host and value to paste.
 */

type Action = "Add" | "Change" | "Fix";

function actionFor(record: DnsRecord): Action {
  if (record.state === "MISMATCH") return "Change";
  if (record.state === "CONFLICT") return "Fix";
  return "Add";
}

const ACTION_TONE: Record<Action, "accent" | "warn" | "crit"> = { Add: "accent", Change: "warn", Fix: "crit" };

export function outstandingRecords(domain: DomainDetail): DnsRecord[] {
  const pendingKey = domain.dkimKeys.find((key) => key.status === "PENDING");
  return domain.records.filter((record) => {
    if (record.state === "VERIFIED") return false;
    // A rotation's new key is not required yet, but it is still something
    // the owner has to publish for the rotation to finish.
    if (!record.required) return record.purpose === "DKIM" && Boolean(pendingKey) && record.recordKey === `DKIM:${pendingKey!.selector}`;
    return true;
  });
}

export function DnsTodoList({ domain }: { domain: DomainDetail }) {
  const todo = outstandingRecords(domain);
  if (todo.length === 0) return null;
  const automatic = domain.dnsProvider !== "MANUAL";

  return (
    <section aria-label={`DNS changes needed for ${domain.domainName}`} className="mx-4 mb-3 rounded-[10px] border border-[var(--border)] bg-[var(--s2)]">
      <header className="border-b border-[var(--border)] px-3.5 py-2.5">
        <div className="text-[12.6px] font-semibold text-[var(--ink)]">
          {automatic ? "Waiting for these records" : `To do at your DNS host for ${domain.domainName}`}
          <span className="ml-2 font-normal text-[var(--ink3)]">{todo.length} item{todo.length === 1 ? "" : "s"}</span>
        </div>
        <p className="mt-0.5 text-[11px] text-[var(--ink3)]">
          {automatic
            ? "These are being published automatically. If one keeps failing, the reason is shown under it."
            : "In your DNS host's record editor, enter the Name exactly as shown — it adds the domain itself. Then press Re-check now."}
        </p>
      </header>
      <ol className="divide-y divide-[var(--border)]">
        {todo.map((record, index) => {
          const action = actionFor(record);
          return (
            <li key={record.id} className="px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono-num text-[11px] text-[var(--ink3)]">{index + 1}.</span>
                <Pill tone={ACTION_TONE[action]}>{action}</Pill>
                <span className="text-[12.4px] font-semibold text-[var(--ink)]">
                  {PURPOSE_LABEL[record.purpose]} — {record.type} record
                </span>
              </div>
              {action !== "Add" && record.diagnosis && (
                <p className="mt-1 text-[11.5px] text-[var(--ink2)]">{record.diagnosis}</p>
              )}
              <dl className="mt-1.5 grid gap-1 text-[11.5px] sm:grid-cols-[auto_1fr]">
                <Line label="Type" value={record.type} copy={false} />
                <Line label="Name" value={record.name} hint={record.name === "@" ? `the domain itself, ${record.fqdn}` : record.fqdn} />
                {record.type === "MX" && <Line label="Priority" value={String(record.priority ?? 10)} copy={false} />}
                <Line label={record.type === "MX" ? "Mail server" : record.type === "CNAME" ? "Target" : "Content"} value={record.value} />
                <Line label="TTL" value="Auto or 1 hour" copy={false} />
              </dl>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Line({ label, value, hint, copy = true }: { label: string; value: string; hint?: string; copy?: boolean }) {
  return (
    <>
      <dt className="pt-0.5 text-[10px] uppercase tracking-[0.08em] text-[var(--ink3)] sm:w-[84px]">{label}</dt>
      <dd className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1 break-all font-mono-num text-[var(--ink)]">
          {value}
          {hint && <span className="ml-1.5 font-sans text-[var(--ink3)]">({hint})</span>}
        </span>
        {copy && <CopyButton value={value} label={`${label.toLowerCase()} ${value.slice(0, 24)}`} />}
      </dd>
    </>
  );
}

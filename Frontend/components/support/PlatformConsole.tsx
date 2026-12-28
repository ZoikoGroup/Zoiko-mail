"use client";

import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ApiError } from "@/lib/api-client";
import {
  clearTokens,
  getPlatformToken,
  isLoggedIn,
  setSignOutNotice,
} from "@/lib/auth-storage";
// import { useLogout } from "@/lib/auth-hooks";
import { useLogout, useMe } from "@/lib/auth-hooks";
import { resolveWorkspaceHref, workspaceDenialNotice } from "@/lib/workspace";
import Image from "next/image";
import {
  fetchPlatformDomainDetail,
  fetchPlatformMailboxDetail,
  fetchPlatformOverview,
  fetchPlatformTenantOverview,
  listPlatformAudit,
  listPlatformDeliveryEvents,
  listPlatformJobs,
  listPlatformProviderEvents,
  listPlatformSuppressions,
  listPlatformTokens,
  retryPlatformJob,
  searchPlatformTenants,
  type PlatformAuditEvent,
  type PlatformDeliveryEvent,
  type PlatformDomainDetail,
  type PlatformIssue,
  type PlatformJob,
  type PlatformListParams,
  type PlatformMailboxDetail,
  type PlatformOverview,
  type PlatformProviderEvent,
  type PlatformSuppression,
  type PlatformTenant,
  type PlatformTokenHealth,
  type TenantOverview,
} from "@/lib/support-api";
import { useLiveRefresh } from "@/lib/support-hooks";
import { supportStyles } from "@/components/support/support-styles";
import TicketsPage, { TableSkeleton } from "@/components/support/TicketsPage";
import PublicAletPage from "@/components/support/PublicAletPage";
import { Spinner } from "@/components/ui/Spinner";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { BrandLoader } from "@/components/ui/BrandLoader";
import { CONSOLE_SIGN_IN_PATH } from "@/lib/member-sign-in";
import { AccessDenied } from "@/components/ui/AccessDenied";
import {
  AlarmClock,
  AlertCircle,
  AlertTriangle,
  Ban,
  BellRing,
  Boxes,
  Building2,
  Cog,
  Flame,
  Globe,
  KeyRound,
  Link2,
  Mail,
  RotateCw,
  ScrollText,
  Send,
  Server,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  Users,
  XCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

type PageId = "overview" | "tenants" | "tokens" | "suppressions" | "jobs" | "provider-events" | "delivery-events" | "audit" | "tickets" | "public-alet";

const PAGES: Array<{ id: PageId; label: string; icon: string }> = [
  { id: "overview", label: "Workspace Overview", icon: "◈" },
  { id: "tenants", label: "Tenants", icon: "▣" },
  { id: "tokens", label: "Tokens", icon: "🗝" },
  { id: "delivery-events", label: "Delivery Events", icon: "✉" },
  { id: "provider-events", label: "Provider Events", icon: "⇄" },
  { id: "jobs", label: "Background Jobs", icon: "⛭" },
  { id: "audit", label: "Audit Logs", icon: "🛡" },
  { id: "suppressions", label: "Suppressions", icon: "⊘" },
  { id: "tickets", label: "Tickets", icon: "✎" },
  { id: "public-alet", label: "Public Chatbot", icon: "◌" },
];

const JOB_TYPES = ["DATA_EXPORT", "DATA_DELETION", "NOTIFICATION_DIGEST", "IMAP_SYNC", "SMTP_SEND", "AI_EXTRACTION", "AI_DRAFT_GENERATION"];
const JOB_STATUSES = ["PENDING", "RUNNING", "RETRY", "COMPLETED", "FAILED", "CANCELLED"];

const COUNT_ICONS: Record<string, LucideIcon> = {
  members: Users,
  mailboxes: Mail,
  domains: Globe,
  connectedAccounts: Link2,
  providerEvents: BellRing,
  deliveryEvents: Send,
  jobs: Cog,
  audit: ScrollText,
  grants: KeyRound,
  suppressions: Ban,
};

function apiErrorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : "Something went wrong";
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ago(iso: string | null | undefined): string {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return iso;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function pillOf(status: string | null | undefined): string {
  const s = (status ?? "").toLowerCase();
  if (!s || s === "unknown") return "nu";
  if (/fail|error|crit|dead|revok|bounce|reject/.test(s)) return "crit";
  if (/pend|retry|warn|degrad|unverified|processing|queued|hold|ready|scheduled/.test(s)) return "warn";
  if (/ok|active|complete|verified|success|deliver|open|resolved|enabled|ready/.test(s)) return "ok";
  return "nu";
}

function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

function val(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  if (v == null) return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// ---------------------------------------------------------------------------
// Generic list hook for the collection pages.
// ---------------------------------------------------------------------------

function useList<T>(
  fetchFn: (p: PlatformListParams) => Promise<Record<string, T[]>>,
  key: string,
  ns = key,
) {
  const [params, setParams] = useState<PlatformListParams>({ limit: 50 });

  // On the shared query cache, as the tenant console's identical hook is.
  // Six pages reach this one, and with bespoke state each refetched from
  // scratch whenever the operator moved between tabs — during an incident,
  // which is when people move between tabs most. `key` names the array in
  // the response envelope; `ns` namespaces the cache entry. The two are not
  // the same: provider events, delivery events and audit all answer under
  // `{ events }`, and sharing the envelope name as the cache key made the
  // first page clicked feed its rows to the other two.
  const query = useQuery({
    queryKey: ["support", "platform-list", ns, params],
    queryFn: () => fetchFn(params),
    staleTime: 15_000,
    // Keeps the current page on screen while the next loads, so changing a
    // filter does not blank the table and jump the scroll position.
    placeholderData: (prev) => prev,
  });

  const reload = useCallback(() => {
    void query.refetch();
  }, [query]);

  // Runbook §5 sets a fifteen-minute initial response for a P0, which a
  // screen that only loads once cannot support: the operator would have to
  // keep pressing refresh to find out anything had happened. Every list in
  // this console keeps itself current, and pauses while the tab is hidden.
  useLiveRefresh(reload);

  // placeholderData keeps the previous page on screen while the next loads,
  // which is right for a filter change and wrong for a refusal: a grant that
  // has just expired would leave the customer's rows sitting under the error
  // banner. §7 makes the expiry the control, so a failed read shows nothing.
  // The bespoke fetch this replaced cleared its rows on error; keeping that
  // was not optional.
  const rows = query.error ? [] : ((query.data?.[key] ?? []) as T[]);

  return {
    params,
    setParams,
    rows,
    loading: query.isLoading,
    error: query.error ? apiErrorMessage(query.error) : null,
    reload,
  };
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function LoadErr({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="notice" style={{ background: "var(--crit-soft)", borderColor: "var(--crit)" }}>
      <b>⚠</b>
      <div style={{ flex: 1 }}>{error}</div>
      <button className="btn sm" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function Table({ headers, children }: { headers: string[]; children: React.ReactNode }) {
  return (
    <div className="tblwrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Pill({ status }: { status: string | null | undefined }) {
  return <span className={`pill ${pillOf(status)}`}>{status ?? "—"}</span>;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function OverviewPage({
  data,
  onOpenTenant,
  onOpenTickets,
}: {
  data: PlatformOverview | null;
  onOpenTenant: (tenantId: string) => void;
  onOpenTickets: () => void;
}) {
  if (!data) return null;
  const s = data.stats;
  const ts = data.ticketStats;
  const stats: Array<{ label: string; val: string | number; tone: string; sub: string; icon?: LucideIcon }> = [
    { label: "Active Tenants", val: s.activeTenants, tone: "", sub: "across the platform", icon: Building2 },
    { label: "Members", val: s.tenantMembers, tone: "", sub: "tenant users", icon: Users },
    { label: "Active Mailboxes", val: s.activeMailboxes, tone: "", sub: "connected inboxes", icon: Mail },
    { label: "Configured Domains", val: s.configuredDomains, tone: "", sub: "verified + pending", icon: Globe },
    { label: "Provider Accounts", val: s.providerAccounts, tone: "", sub: "connected OAuth accounts", icon: Link2 },
    { label: "Failed Sends 24h", val: s.failedSends24h, tone: s.failedSends24h > 0 ? "crit" : "ok", sub: "rejected / bounced", icon: AlertCircle },
    { label: "Sync Failures 24h", val: s.syncFailures24h, tone: s.syncFailures24h > 0 ? "warn" : "ok", sub: "provider webhook errors", icon: AlertTriangle },
    { label: "Failed Jobs", val: s.failedJobs, tone: s.failedJobs > 0 ? "crit" : "ok", sub: "exhausted retries", icon: XCircle },
    { label: "Retry Jobs", val: s.retryJobs, tone: s.retryJobs > 0 ? "warn" : "ok", sub: "scheduled to retry", icon: RotateCw },
    { label: "Open Tickets", val: ts.open, tone: ts.open > 0 ? "" : "ok", sub: "not resolved or closed", icon: Ticket },
    { label: "Overdue SLA", val: ts.overdue, tone: ts.overdue > 0 ? "crit" : "ok", sub: "breached response time", icon: AlarmClock },
    { label: "Urgent Tickets", val: ts.urgent, tone: ts.urgent > 0 ? "crit" : "ok", sub: "URGENT severity open", icon: Flame },
  ];

  return (
    <div>
      <div className="stats">
        {stats.map((st) => (
          <div key={st.label} className={`stat ${st.tone}`}>
            <div className="stt">
              <div className="lbl">{st.label}</div>
              {st.icon && (
                <span className="ic">
                  <st.icon size={14} />
                </span>
              )}
            </div>
            <div className="val">{st.val}</div>
            <div className="sub">{st.sub}</div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="hd">
          <h2>Provider Health Matrix</h2>
        </div>
        <div className="bd">
          <Table headers={["Provider", "Accounts", "Status", "Count"]}>
            {data.providerHealth.matrix.map((m, i) => (
              <tr key={`${m.provider}-${m.status}-${i}`}>
                <td className="nm">{m.provider || "unknown"}</td>
                <td>{m.count}</td>
                <td>
                  <Pill status={m.status} />
                </td>
                <td className="mo">{m.count}</td>
              </tr>
            ))}
            {data.providerHealth.matrix.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  No provider accounts connected yet.
                </td>
              </tr>
            )}
          </Table>
        </div>
      </div>

      <div className="card">
        <div className="hd">
          <h2>Cross-Tenant Issues</h2>
          <div className="sp">
            <span className="pill warn">{data.issues.filter((i) => i.status === "OPEN").length} open</span>
          </div>
        </div>
        <div className="bd">
          <Table
            headers={["Kind", "Tenant", "Resource", "Status", "Error", "Since"]}
          >
            {data.issues.map((issue: PlatformIssue) => (
              <tr
                key={issue.id}
                className="clickable"
                onClick={() => onOpenTenant(issue.tenantId)}
              >
                <td>
                  <span className="pill accent">{issue.kind}</span>
                </td>
                <td className="nm">{issue.tenantName}</td>
                <td className="mo">
                  {issue.resourceType} · {shortId(issue.resource)}
                </td>
                <td>
                  <Pill status={issue.status} />
                </td>
                <td className="mo muted">{issue.error ?? "—"}</td>
                <td className="muted">{ago(issue.createdAt)}</td>
              </tr>
            ))}
            {data.issues.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No open issues across the platform.
                </td>
              </tr>
            )}
          </Table>
        </div>
      </div>
    </div>
  );
}

function TenantDetail({
  tenant,
  onBack,
  onOpenDomain,
  onOpenMailbox,
}: {
  tenant: TenantOverview;
  onBack: () => void;
  onOpenDomain: (tenantId: string, domainId: string) => void;
  onOpenMailbox: (tenantId: string, mailboxId: string) => void;
}) {
  const t = tenant.tenant;
  const counts = t._count ?? {};
  const sections: Array<{
    label: string;
    rows: Array<Record<string, unknown>>;
    cols: string[];
    renderCell?: (row: Record<string, unknown>, col: string) => string;
  }> = [
      { label: `Members (${tenant.members.length})`, rows: tenant.members, cols: ["name", "email", "role", "status"] },
      { label: `Mailboxes (${tenant.mailboxes.length})`, rows: tenant.mailboxes, cols: ["email", "provider", "status", "isPrimary"] },
      { label: `Domains (${tenant.domains.length})`, rows: tenant.domains, cols: ["domainName", "verificationStatus", "mxStatus", "spfStatus", "dkimStatus", "dmarcStatus"] },
      { label: `Connected Accounts (${tenant.connectedAccounts.length})`, rows: tenant.connectedAccounts, cols: ["email", "provider", "accountStatus", "lastSyncAt"] },
      { label: `Provider Events (${tenant.providerEvents.length})`, rows: tenant.providerEvents, cols: ["provider", "accountEmail", "eventType", "processingStatus", "errorCode", "receivedAt"] },
      { label: `Delivery Events (${tenant.deliveryEvents.length})`, rows: tenant.deliveryEvents, cols: ["type", "failureCode", "failureReason", "createdAt"] },
      { label: `Jobs (${tenant.jobs.length})`, rows: tenant.jobs, cols: ["type", "status", "attempts", "runAt", "completedAt", "lastError"] },
      {
        label: `Audit (${tenant.audit.length})`,
        rows: tenant.audit,
        cols: ["eventType", "actor", "resource", "result", "createdAt"],
        renderCell: (row, col) => {
          if (col === "actor") {
            const a = row.actor;
            if (a && typeof a === "object") {
              const rec = a as Record<string, unknown>;
              return String(rec.displayName ?? rec.email ?? "system");
            }
            return "system";
          }
          return val(row, col);
        },
      },
    ];

  return (
    <div>
      <button className="btn sm" onClick={onBack}>
        ← Back to tenants
      </button>

      <div className="pagehd" style={{ marginTop: 14 }}>
        <div>
          <h1>{t.name}</h1>
          <p>
            {t.id} · created {fmt(t.createdAt)}
          </p>
        </div>
        <div className="sp">
          <Pill status={t.status} />
          <span className="pill accent">{t.planCode || "no plan"}</span>
        </div>
      </div>

      <div className="stats">
        {Object.entries(counts).map(([k, v]) => {
          const Icon = COUNT_ICONS[k] ?? Boxes;
          return (
            <div key={k} className="stat">
              <div className="stt">
                <div className="lbl">{k}</div>
                <span className="ic">
                  <Icon size={14} />
                </span>
              </div>
              <div className="val">{String(v)}</div>
            </div>
          );
        })}
      </div>

      {sections.map((sec) => (
        <div key={sec.label} className="card">
          <div className="hd">
            <h2>{sec.label}</h2>
          </div>
          <div className="bd">
            <Table headers={sec.cols.map((c) => c)}>
              {sec.rows.map((row, i) => {
                const isDomain = sec.label.startsWith("Domains");
                const isMailbox = sec.label.startsWith("Mailboxes");
                const rowClass = isDomain || isMailbox ? "clickable" : undefined;
                const onClick = isDomain
                  ? () => onOpenDomain(tenant.tenant.id, String(row.id))
                  : isMailbox
                    ? () => onOpenMailbox(tenant.tenant.id, String(row.id))
                    : undefined;
                return (
                  <tr key={i} className={rowClass} onClick={onClick}>
                    {sec.cols.map((c) => (
                      <td key={c} className={c === "email" || c === "domainName" ? "mo" : undefined}>
                        {c === "status" || c === "processingStatus" || c === "verificationStatus" ? (
                          <Pill status={val(row, c)} />
                        ) : (
                          (sec.renderCell ? sec.renderCell(row, c) : val(row, c))
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {sec.rows.length === 0 && (
                <tr>
                  <td colSpan={sec.cols.length} className="muted">
                    None found.
                  </td>
                </tr>
              )}
            </Table>
          </div>
        </div>
      ))}

      {tenant.grants.length > 0 && (
        <div className="card">
          <div className="hd">
            <h2>Support Grants ({tenant.grants.length})</h2>
          </div>
          <div className="bd">
            <Table headers={["Reason", "Member", "Scopes", "Status", "Expires"]}>
              {tenant.grants.map((g) => (
                <tr key={g.id}>
                  <td>{g.reason}</td>
                  <td>{g.supportMember?.displayName ?? "—"}</td>
                  <td className="mo">{g.scopes.join(", ")}</td>
                  <td>
                    <Pill status={g.revokedAt ? "revoked" : new Date(g.expiresAt).getTime() < Date.now() ? "expired" : "active"} />
                  </td>
                  <td className="muted">{fmt(g.expiresAt)}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}

      {tenant.suppressions.length > 0 && (
        <div className="card">
          <div className="hd">
            <h2>Suppressions ({tenant.suppressions.length})</h2>
          </div>
          <div className="bd">
            <Table headers={["Email hash", "Reason", "Active", "Since"]}>
              {tenant.suppressions.map((sp) => (
                <tr key={sp.id}>
                  <td className="mo">{sp.emailHash}</td>
                  <td>{sp.reason}</td>
                  <td>
                    <Pill status={sp.active ? "active" : "inactive"} />
                  </td>
                  <td className="muted">{ago(sp.createdAt)}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

function DomainDetail({ data, onBack }: { data: PlatformDomainDetail; onBack: () => void }) {
  const d = data.domain;
  return (
    <div>
      <button className="btn sm" onClick={onBack}>← Back to tenant</button>
      <div className="pagehd" style={{ marginTop: 14 }}>
        <div>
          <h1>{d.domainName}</h1>
          <p>{d.id} · created {fmt(d.createdAt)}</p>
        </div>
        <div className="sp">
          <Pill status={d.verificationStatus} />
          {d.sendingEnabled && <span className="pill ok">sending enabled</span>}
        </div>
      </div>
      <div className="stats">
        <div className="stat">
          <div className="stt"><div className="lbl">MX</div><span className="ic"><Server size={14} /></span></div>
          <div className="val"><Pill status={d.mxStatus} /></div>
        </div>
        <div className="stat">
          <div className="stt"><div className="lbl">SPF</div><span className="ic"><ShieldCheck size={14} /></span></div>
          <div className="val"><Pill status={d.spfStatus} /></div>
        </div>
        <div className="stat">
          <div className="stt"><div className="lbl">DKIM</div><span className="ic"><KeyRound size={14} /></span></div>
          <div className="val"><Pill status={d.dkimStatus} /></div>
        </div>
        <div className="stat">
          <div className="stt"><div className="lbl">DMARC</div><span className="ic"><ShieldAlert size={14} /></span></div>
          <div className="val"><Pill status={d.dmarcStatus} /></div>
        </div>
      </div>
      {d.errorDetails && (
        <div className="card">
          <div className="hd"><h2>Error Details</h2></div>
          <div className="bd pad muted">{d.errorDetails}</div>
        </div>
      )}
      {data.checks.length > 0 && (
        <div className="card">
          <div className="hd"><h2>DNS Check History ({data.checks.length})</h2></div>
          <div className="bd">
            <Table headers={["Verification", "MX", "SPF", "DKIM", "DMARC", "Checked"]}>
              {data.checks.map((c) => (
                <tr key={c.id}>
                  <td><Pill status={c.verificationStatus} /></td>
                  <td><Pill status={c.mxStatus} /></td>
                  <td><Pill status={c.spfStatus} /></td>
                  <td><Pill status={c.dkimStatus} /></td>
                  <td><Pill status={c.dmarcStatus} /></td>
                  <td className="muted">{fmt(c.checkedAt)}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

function MailboxDetail({ data, onBack }: { data: PlatformMailboxDetail; onBack: () => void }) {
  const m = data.mailbox;
  return (
    <div>
      <button className="btn sm" onClick={onBack}>← Back to tenant</button>
      <div className="pagehd" style={{ marginTop: 14 }}>
        <div>
          <h1>{m.address}</h1>
          <p>{m.id} · created {fmt(m.createdAt)}</p>
        </div>
        <div className="sp">
          {m.sendSuspendedAt && <span className="pill crit">suspended</span>}
          {m.member && <span className="pill accent">{m.member.displayName}</span>}
        </div>
      </div>
      {m.member && (
        <div className="card">
          <div className="hd"><h2>Owner</h2></div>
          <div className="bd pad">
            <div className="kv"><span>Email</span><span>{m.member.email}</span></div>
            <div className="kv"><span>Status</span><span>{m.member.status}</span></div>
            <div className="kv"><span>Last login</span><span>{fmt(m.member.lastLoginAt)}</span></div>
          </div>
        </div>
      )}
      {m.connectedAccounts.length > 0 && (
        <div className="card">
          <div className="hd"><h2>Connected Accounts ({m.connectedAccounts.length})</h2></div>
          <div className="bd">
            <Table headers={["Provider", "Email", "Status", "Last Sync", "Error"]}>
              {m.connectedAccounts.map((a) => (
                <tr key={a.id}>
                  <td><span className="pill accent">{a.provider}</span></td>
                  <td className="mo">{a.email}</td>
                  <td><Pill status={a.status} /></td>
                  <td className="muted">{ago(a.lastSyncedAt)}</td>
                  <td className="mo muted">{a.lastErrorCode ?? "—"}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
      {data.syncJobs.length > 0 && (
        <div className="card">
          <div className="hd"><h2>Sync Jobs ({data.syncJobs.length})</h2></div>
          <div className="bd">
            <Table headers={["Type", "Status", "Attempts", "Last Error", "Run At"]}>
              {data.syncJobs.map((j: Record<string, unknown>) => (
                <tr key={String(j.id)}>
                  <td><span className="pill accent">{String(j.type)}</span></td>
                  <td><Pill status={String(j.status)} /></td>
                  <td className="mo">{String(j.attempts)}/{String(j.maxAttempts)}</td>
                  <td className="mo muted">{String(j.lastError ?? "—")}</td>
                  <td className="muted">{ago(String(j.runAt))}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
      {data.providerEvents.length > 0 && (
        <div className="card">
          <div className="hd"><h2>Provider Events ({data.providerEvents.length})</h2></div>
          <div className="bd">
            <Table headers={["Provider", "Event", "Status", "Error", "Received"]}>
              {data.providerEvents.map((e: Record<string, unknown>) => (
                <tr key={String(e.id)}>
                  <td>{String(e.provider)}</td>
                  <td className="mo">{String(e.eventType)}</td>
                  <td><Pill status={String(e.processingStatus)} /></td>
                  <td className="mo muted">{String(e.errorCode ?? "—")}</td>
                  <td className="muted">{ago(String(e.receivedAt))}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
      {data.deliveryEvents.length > 0 && (
        <div className="card">
          <div className="hd"><h2>Delivery Events ({data.deliveryEvents.length})</h2></div>
          <div className="bd">
            <Table headers={["Type", "Failure", "Subject", "Created"]}>
              {data.deliveryEvents.map((e: Record<string, unknown>) => (
                <tr key={String(e.id)}>
                  <td><Pill status={String(e.type)} /></td>
                  <td className="mo muted">{e.failureCode ? `${String(e.failureCode)}${e.failureReason ? ` · ${String(e.failureReason)}` : ""}` : "—"}</td>
                  <td className="muted">{String(e.subject ?? "—")}</td>
                  <td className="muted">{fmt(String(e.createdAt))}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

function TenantsPage({
  initialOpenTenant,
  onConsumed,
}: {
  initialOpenTenant?: string | null;
  onConsumed?: () => void;
}) {
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [tenants, setTenants] = useState<PlatformTenant[]>([]);
  // True from the start: the list is searched on mount, so the first frame
  // shows placeholder rows rather than "No tenants found."
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<TenantOverview | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [domainDetail, setDomainDetail] = useState<PlatformDomainDetail | null>(null);
  const [domainLoading, setDomainLoading] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [mailboxDetail, setMailboxDetail] = useState<PlatformMailboxDetail | null>(null);
  const [mailboxLoading, setMailboxLoading] = useState(false);
  const [mailboxError, setMailboxError] = useState<string | null>(null);

  const search = useCallback(async (query: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await searchPlatformTenants(query);
      setTenants(res.tenants);
    } catch (e) {
      setError(apiErrorMessage(e));
      setTenants([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    search("");
  }, [search]);

  useEffect(() => {
    if (initialOpenTenant) {
      openTenant(initialOpenTenant);
      onConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOpenTenant]);

  const openTenant = useCallback(async (tenantId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    setDomainDetail(null);
    setMailboxDetail(null);
    try {
      const res = await fetchPlatformTenantOverview(tenantId);
      setDetail(res);
    } catch (e) {
      setDetailError(apiErrorMessage(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const openDomain = useCallback(async (tenantId: string, domainId: string) => {
    setDomainLoading(true);
    setDomainError(null);
    try {
      const res = await fetchPlatformDomainDetail(tenantId, domainId);
      setDomainDetail(res);
    } catch (e) {
      setDomainError(apiErrorMessage(e));
    } finally {
      setDomainLoading(false);
    }
  }, []);

  const openMailbox = useCallback(async (tenantId: string, mailboxId: string) => {
    setMailboxLoading(true);
    setMailboxError(null);
    try {
      const res = await fetchPlatformMailboxDetail(tenantId, mailboxId);
      setMailboxDetail(res);
    } catch (e) {
      setMailboxError(apiErrorMessage(e));
    } finally {
      setMailboxLoading(false);
    }
  }, []);

  if (domainLoading) return <div><button className="btn sm" onClick={() => setDomainDetail(null)}>← Back to tenant</button><BrandLoader variant="panel" label="Loading domain" /></div>;
  if (domainError) return <div><button className="btn sm" onClick={() => { setDomainError(null); setDomainDetail(null); }}>← Back to tenant</button><LoadErr error={domainError} onRetry={() => { }} /></div>;
  if (domainDetail) return <DomainDetail data={domainDetail} onBack={() => setDomainDetail(null)} />;

  if (mailboxLoading) return <div><button className="btn sm" onClick={() => setMailboxDetail(null)}>← Back to tenant</button><BrandLoader variant="panel" label="Loading mailbox" /></div>;
  if (mailboxError) return <div><button className="btn sm" onClick={() => { setMailboxError(null); setMailboxDetail(null); }}>← Back to tenant</button><LoadErr error={mailboxError} onRetry={() => { }} /></div>;
  if (mailboxDetail) return <MailboxDetail data={mailboxDetail} onBack={() => setMailboxDetail(null)} />;

  if (detailLoading) return <BrandLoader variant="panel" label="Loading tenant" />;
  if (detailError) return <LoadErr error={detailError} onRetry={() => openTenant(detail?.tenant.id ?? "")} />;

  if (detail) return <TenantDetail tenant={detail} onBack={() => setDetail(null)} onOpenDomain={openDomain} onOpenMailbox={openMailbox} />;

  return (
    <div>
      <div className="filterbar">
        <div className="gsearch" style={{ maxWidth: 360, marginLeft: 0 }}>
          <span>⌕</span>
          <input
            placeholder="Search tenants by name or id…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setApplied(q);
                search(q);
              }
            }}
          />
        </div>
        <button
          className="btn pri"
          onClick={() => {
            setApplied(q);
            search(q);
          }}
        >
          Search
        </button>
      </div>

      {error && <LoadErr error={error} onRetry={() => search(applied)} />}

      <div className="card">
        <div className="hd">
          <h2>{applied ? `Tenants matching "${applied}"` : "All tenants"}</h2>
          <div className="sp">
            <span className="pill nu">{tenants.length}</span>
          </div>
        </div>
        {loading ? (
          <TableSkeleton cols={8} />
        ) : (
          <div className="bd">
            <Table headers={["Tenant", "Status", "Plan", "Members", "Mailboxes", "Domains", "Accounts", "Created"]}>
              {tenants.map((t) => (
                <tr key={t.id} className="clickable" onClick={() => openTenant(t.id)}>
                  <td className="nm">{t.name}</td>
                  <td>
                    <Pill status={t.status} />
                  </td>
                  <td>
                    <span className="pill accent">{t.planCode || "—"}</span>
                  </td>
                  <td>{t.members}</td>
                  <td>{t.mailboxes}</td>
                  <td>{t.domains}</td>
                  <td>{t.connectedAccounts}</td>
                  <td className="muted">{ago(t.createdAt)}</td>
                </tr>
              ))}
              {tenants.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="muted">
                    No tenants found.
                  </td>
                </tr>
              )}
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}

function FilterInputs({
  q,
  setQ,
  selectLabel,
  selectValue,
  selectOptions,
  setSelectValue,
  extraSelectLabel,
  extraSelectValue,
  extraSelectOptions,
  setExtraSelectValue,
  onApply,
  onReset,
}: {
  q: string;
  setQ: (v: string) => void;
  selectLabel: string;
  selectValue: string;
  selectOptions: string[];
  setSelectValue: (v: string) => void;
  extraSelectLabel?: string;
  extraSelectValue?: string;
  extraSelectOptions?: string[];
  setExtraSelectValue?: (v: string) => void;
  onApply: () => void;
  onReset: () => void;
}) {
  return (
    <div className="filterbar">
      <div className="searchin">
        <span>⌕</span>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <select className="fselect" value={selectValue} onChange={(e) => setSelectValue(e.target.value)}>
        <option value="">{selectLabel}</option>
        {selectOptions.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
      {extraSelectLabel !== undefined &&
        extraSelectValue !== undefined &&
        extraSelectOptions &&
        setExtraSelectValue && (
          <select
            className="fselect"
            value={extraSelectValue}
            onChange={(e) => setExtraSelectValue(e.target.value)}
          >
            <option value="">{extraSelectLabel}</option>
            {extraSelectOptions.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        )}
      <button className="btn pri" onClick={onApply}>
        Apply
      </button>
      <button className="btn" onClick={onReset}>
        Reset
      </button>
    </div>
  );
}

function ListShell<T>({
  loading,
  error,
  onRetry,
  title,
  count,
  headers,
  rows,
  render,
  empty,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  title: string;
  count: number;
  headers: string[];
  rows: T[];
  render: (row: T, i: number) => React.ReactNode;
  empty: string;
}) {
  return (
    <div>
      {error && <LoadErr error={error} onRetry={onRetry} />}
      <div className="card">
        <div className="hd">
          <h2>{title}</h2>
          <div className="sp">
            <span className="pill nu">{count}</span>
          </div>
        </div>
        {loading ? (
          <TableSkeleton cols={headers.length} />
        ) : (
          <div className="bd">
            <Table headers={headers}>{rows.map(render)}</Table>
            {count === 0 && (
              <div className="bd pad muted" style={{ paddingTop: 12, paddingBottom: 16 }}>
                {empty}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ProviderEventsPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformProviderEvent>(listPlatformProviderEvents, "events", "provider-events");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState("");

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Status"
        selectValue={status}
        selectOptions={["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "DEAD", "IGNORED"]}
        setSelectValue={setStatus}
        extraSelectLabel="Provider"
        extraSelectValue={provider}
        extraSelectOptions={["GMAIL", "OUTLOOK", "GENERIC"]}
        setExtraSelectValue={setProvider}
        onApply={() => setParams({ q, status, provider, limit: 50 })}
        onReset={() => {
          setQ("");
          setStatus("");
          setProvider("");
          setParams({ limit: 50 });
        }}
      />
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Provider Events"
        count={rows.length}
        headers={["Tenant", "Provider", "Account", "Event", "Processing", "Error", "Attempts", "Received"]}
        rows={rows}
        render={(ev) => (
          <tr key={ev.id}>
            <td className="nm">{ev.tenantName}</td>
            <td>{ev.provider}</td>
            <td className="mo">{ev.accountEmail || "—"}</td>
            <td className="mo">{ev.eventType}</td>
            <td>
              <Pill status={ev.processingStatus} />
            </td>
            <td className="mo muted">{ev.errorCode ?? "—"}</td>
            <td className="mo">
              {ev.attempts}/{ev.maxAttempts}
            </td>
            <td className="muted">{ago(ev.receivedAt)}</td>
          </tr>
        )}
        empty="No provider events match."
      />
    </div>
  );
}

function DeliveryEventsPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformDeliveryEvent>(listPlatformDeliveryEvents, "events", "delivery-events");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Type"
        selectValue={type}
        selectOptions={["BOUNCE", "COMPLAINT", "DELIVERY", "OPEN", "CLICK", "SYNC_ERROR", "RATE_LIMIT"]}
        setSelectValue={setType}
        onApply={() => setParams({ q, type, limit: 50 })}
        onReset={() => {
          setQ("");
          setType("");
          setParams({ limit: 50 });
        }}
      />
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Delivery Events"
        count={rows.length}
        headers={["Type", "Tenant", "Subject", "Failure", "Created"]}
        rows={rows}
        render={(ev) => (
          <tr key={ev.id}>
            <td>
              <Pill status={ev.type} />
            </td>
            <td className="nm">{ev.tenantName}</td>
            <td className="muted">{ev.message?.subject ?? "—"}</td>
            <td className="mo muted">
              {ev.failureCode ? `${ev.failureCode}${ev.failureReason ? ` · ${ev.failureReason}` : ""}` : "—"}
            </td>
            <td className="muted">{ago(ev.createdAt)}</td>
          </tr>
        )}
        empty="No delivery events match."
      />
    </div>
  );
}

function AuditPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformAuditEvent>(listPlatformAudit, "events", "audit");
  const [q, setQ] = useState("");

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Result"
        selectValue={params.result ?? ""}
        selectOptions={["SUCCESS", "DENIED", "FAILED"]}
        setSelectValue={(v) => setParams({ ...params, result: v })}
        onApply={() => setParams({ q, result: params.result, limit: 50 })}
        onReset={() => {
          setQ("");
          setParams({ limit: 50 });
        }}
      />
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Audit"
        count={rows.length}
        headers={["Event", "Actor", "Tenant", "Resource", "Result", "When"]}
        rows={rows}
        render={(ev) => (
          <tr key={ev.id}>
            <td>
              <span className="pill nu">{ev.eventType}</span>
            </td>
            <td>{ev.actor?.displayName ?? ev.actor?.email ?? "system"}</td>
            <td className="nm">{ev.tenantName}</td>
            <td className="mo muted">
              {ev.resource ? `${ev.resource}` : "—"}
            </td>
            <td>
              <Pill status={ev.result} />
            </td>
            <td className="muted">{fmt(ev.createdAt)}</td>
          </tr>
        )}
        empty="No audit events match."
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tokens — fleet credential health. Metadata only: what each OAuth connection
// is, who owns it, when it last synced, and when its token or webhook watch
// expires. The secret manager holds the actual credentials; they never reach
// this surface (see SupportService.listTokens).
// ---------------------------------------------------------------------------

function TokensPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformTokenHealth>(listPlatformTokens, "tokens");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState("");

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Status"
        selectValue={status}
        selectOptions={["PENDING", "ACTIVE", "REAUTH_REQUIRED", "DEGRADED", "DISCONNECTED"]}
        setSelectValue={setStatus}
        extraSelectLabel="Provider"
        extraSelectValue={provider}
        extraSelectOptions={["GMAIL", "MICROSOFT_365", "IMAP_SMTP"]}
        setExtraSelectValue={setProvider}
        onApply={() => setParams({ q, status, provider, limit: 50 })}
        onReset={() => {
          setQ("");
          setStatus("");
          setProvider("");
          setParams({ limit: 50 });
        }}
      />
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Provider Tokens"
        count={rows.length}
        headers={["Provider", "Account", "Tenant", "Status", "Reauth", "Token expires", "Watch expires", "Last sync", "Last error"]}
        rows={rows}
        render={(tok) => (
          <tr key={tok.id}>
            <td>
              <span className="pill accent">{tok.provider}</span>
            </td>
            <td className="mo nm">
              {tok.email}
              <div className="muted" style={{ fontSize: 11 }}>
                {tok.owner?.displayName ?? tok.owner?.email ?? "—"}
              </div>
            </td>
            <td className="nm">{tok.tenantName}</td>
            <td>
              <Pill status={tok.status} />
            </td>
            <td>
              <Pill status={tok.reauthRequired ? "REAUTH REQUIRED" : tok.status === "DISCONNECTED" ? "disconnected" : "ok"} />
            </td>
            <td className="muted">{fmt(tok.tokenExpiresAt)}</td>
            <td className="muted">{fmt(tok.watchExpiresAt)}</td>
            <td className="muted">{tok.lastSyncedAt ? ago(tok.lastSyncedAt) : "—"}</td>
            <td className="mo muted">{tok.lastErrorCode ?? "—"}</td>
          </tr>
        )}
        empty="No provider connections match."
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// New standalone list pages
// ---------------------------------------------------------------------------

function SuppressionsPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformSuppression>(listPlatformSuppressions, "suppressions");
  const [q, setQ] = useState("");

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Active"
        selectValue={params.status ?? ""}
        selectOptions={["true", "false"]}
        setSelectValue={(v) => setParams({ ...params, status: v })}
        onApply={() => setParams({ q, status: params.status, limit: 50 })}
        onReset={() => { setQ(""); setParams({ limit: 50 }); }}
      />
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Suppressions"
        count={rows.length}
        headers={["Tenant", "Email Hash", "Reason", "Active", "Since"]}
        rows={rows}
        render={(sp) => (
          <tr key={sp.id}>
            <td className="nm">{sp.tenantName}</td>
            <td className="mo">{sp.emailHash}</td>
            <td>{sp.reason}</td>
            <td><Pill status={sp.active ? "active" : "inactive"} /></td>
            <td className="muted">{ago(sp.createdAt)}</td>
          </tr>
        )}
        empty="No suppressions found."
      />
    </div>
  );
}

function JobsPage() {
  const { params, setParams, rows, loading, error, reload } = useList<PlatformJob>(listPlatformJobs, "jobs");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  const retry = async (jobId: string) => {
    setRetrying(jobId);
    setRetryError(null);
    try {
      await retryPlatformJob(jobId);
      reload();
    } catch (e) {
      setRetryError(apiErrorMessage(e));
    } finally {
      setRetrying(null);
    }
  };

  return (
    <div>
      <FilterInputs
        q={q}
        setQ={setQ}
        selectLabel="Type"
        selectValue={type}
        selectOptions={JOB_TYPES}
        setSelectValue={setType}
        extraSelectLabel="Status"
        extraSelectValue={status}
        extraSelectOptions={JOB_STATUSES}
        setExtraSelectValue={setStatus}
        onApply={() => setParams({ q, type, status, limit: 50 })}
        onReset={() => { setQ(""); setType(""); setStatus(""); setParams({ limit: 50 }); }}
      />
      {retryError && (
        <div className="notice" style={{ background: "var(--crit-soft)", borderColor: "var(--crit)" }}>
          <b>⚠</b>
          <div style={{ flex: 1 }}>{retryError}</div>
        </div>
      )}
      <ListShell
        loading={loading}
        error={error}
        onRetry={reload}
        title="Background Jobs"
        count={rows.length}
        headers={["Type", "Tenant", "Resource", "Status", "Attempts", "Run At", "Completed", "Last Error", "Action"]}
        rows={rows}
        render={(j) => (
          <tr key={j.id}>
            <td className="mo">{j.type}</td>
            <td className="nm">{j.tenantName}</td>
            <td className="mo muted">{j.resource ?? "—"}</td>
            <td><Pill status={j.status} /></td>
            <td className="mo">
              {j.attempts}/{j.maxAttempts}
            </td>
            <td className="muted">{fmt(j.runAt)}</td>
            <td className="muted">{fmt(j.completedAt)}</td>
            <td className="mo muted" title={j.lastError ?? undefined}>{j.lastError ?? "—"}</td>
            <td className="mo">
              {(j.status === "FAILED" || j.status === "CANCELLED") && (
                <button className="btn sm" disabled={retrying === j.id} onClick={() => retry(j.id)}>
                  {retrying === j.id ? "Retrying…" : "Retry"}
                </button>
              )}
            </td>
          </tr>
        )}
        empty="No background jobs match."
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function RailMenu({ current, onNavigate }: { current: PageId; onNavigate?: (id: PageId) => void }) {
  return (
    <>
      {PAGES.map((p) => (
        <button
          key={p.id}
          className={`railitem ${current === p.id ? "on" : ""}`}
          onClick={() => onNavigate?.(p.id)}
        >
          <span className="ico">{p.icon}</span>
          <span>{p.label}</span>
        </button>
      ))}
    </>
  );
}

export default function PlatformConsole() {
  const router = useRouter();
  const logout = useLogout();
  const [page, setPage] = useState<PageId>("overview");
  const [pendingTenant, setPendingTenant] = useState<string | null>(null);
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [globQ, setGlobQ] = useState("");
  const [globOpen, setGlobOpen] = useState(false);
  const [globLoading, setGlobLoading] = useState(false);
  const [globError, setGlobError] = useState<string | null>(null);
  const [globResults, setGlobResults] = useState<{
    tenants: PlatformTenant[];
  } | null>(null);

  // The platform token lives in localStorage, which does not exist during
  // SSR. Reading it at render time makes the server tree differ from the
  // client tree (a staff refresh of /support with a stored token) and throws
  // a React hydration error. Resolve it into state on mount so the first
  // render always matches the server.
  const [mounted, setMounted] = useState(false);
  const [isPlatform, setIsPlatform] = useState(false);

  // Only fetch /auth/me when we're a tenant user. Staff platform tokens are
  // not valid for /auth/me, and calling it triggers a 401 -> refresh-fail ->
  // clearTokens() cascade that wipes the platform token itself.
  const meQuery = useMe();
  const me = isPlatform ? undefined : meQuery.data;
  const meLoading = isPlatform ? false : meQuery.isLoading;

  useEffect(() => {
    setMounted(true);
    setIsPlatform(!!getPlatformToken());
  }, []);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      setOverview(await fetchPlatformOverview());
    } catch (e) {
      setOverviewError(apiErrorMessage(e));
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  // The overview is the alert view: active grants, overdue tickets, provider
  // health. Sixty seconds rather than thirty — it is an aggregate over every
  // workspace, and nothing on it turns on a single event.
  useLiveRefresh(() => void loadOverview(), 60_000);

  // Staff sign in through the ordinary login page: the backend answers
  // STAFF_CONSOLE users with a platform token (stored by login()), so by the
  // time this mounts the session is either already platform-scoped or a
  // tenant session. The only async work left is loading the overview and, for
  // someone with no session at all, getting them to the sign-in form.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      if (!isLoggedIn()) {
        router.replace(CONSOLE_SIGN_IN_PATH);
        return;
      }
      loadOverview();
    })();
    return () => {
      cancelled = true;
    };
  }, [router, loadOverview]);

  // Workspace guard: this is the support workspace, so a tenant session may
  // only be here if it was opened for support.
  //
  // The commented-out version below gated on the role and redirected to
  // whichever console the role implied. That let a session opened elsewhere
  // render this shell — every API call 403s, but the console still drew, the
  // same way /owner drew for an admin session. Reaching another workspace
  // requires signing in for it, so the session that belongs elsewhere is
  // ended here rather than merely redirected.
  //
  // Staff are exempt: a platform token has no tenant membership and no
  // workspace scope, and it is the legitimate way into this console.
  useEffect(() => {
    if (isPlatform || meLoading || !me) return;
    if (me.workspace === "SUPPORT") return;

    setSignOutNotice(workspaceDenialNotice("SUPPORT", me.workspace));
    clearTokens();
    router.replace(CONSOLE_SIGN_IN_PATH);
  }, [isPlatform, me, meLoading, router]);

  const openTenant = useCallback((tenantId: string) => {
    setPendingTenant(tenantId);
    setPage("tenants");
  }, []);

  const runGlobalSearch = useCallback(async (raw: string) => {
    const query = raw.trim();
    setGlobLoading(true);
    setGlobError(null);
    try {
      const t = await searchPlatformTenants(query, 8);
      setGlobResults({ tenants: t.tenants });
      setGlobOpen(true);
    } catch (e) {
      setGlobError(apiErrorMessage(e));
      setGlobResults(null);
      setGlobOpen(true);
    } finally {
      setGlobLoading(false);
    }
  }, []);

  const closeGlobalSearch = useCallback(() => {
    setGlobOpen(false);
    setGlobQ("");
    setGlobResults(null);
    setGlobError(null);
  }, []);

  const openGlobTenant = useCallback((tenantId: string) => {
    closeGlobalSearch();
    openTenant(tenantId);
  }, [closeGlobalSearch, openTenant]);

  // Hydration guard: until mount, render the exact same static tree the
  // server sent (localStorage-aware state is only resolved in the effect
  // above). Everything below can then safely depend on the browser.
  if (!mounted) {
    return <BrandLoader label="Opening the support workspace" />;
  }

  // Loading gate: don't render the staff console until we know whether the
  // user has staff platform access OR the tenant SUPPORT role. Without this,
  // a member briefly sees the console UI before the guard redirects them.
  // Staff platform users skip this because their access doesn't depend on /auth/me.
  if (!isPlatform && (meLoading || !me)) {
    return <BrandLoader label="Opening the support workspace" />;
  }
  // if (!isPlatform && me && me.membership.role !== "SUPPORT") {
  //   return null;
  // }

  // Loading gate change:
  if (!isPlatform && me && me.membership.role !== "SUPPORT") {
    return <AccessDenied role={me.membership.role} dashboard="support" />;
  }

  return (
    <div className="support-workspace">
      <style jsx global>
        {supportStyles}
      </style>

      {mobileOpen && (
        <div className="drawer">
          <div className="scrim" onClick={() => setMobileOpen(false)} />
          <div className="panel">
<div className="drawerhead">
              <Image src="/ZoikoMail_Logo_DarkBG_PNG.png" width={400} height={100} className="h-10 w-auto" alt="Zoiko Mail" priority />
              <button className="menubtn" onClick={() => setMobileOpen(false)} aria-label="Close menu">
                ✕
              </button>
            </div>
            <RailMenu
              current={page}
              onNavigate={(id) => {
                setPage(id);
                setMobileOpen(false);
              }}
            />
          </div>
        </div>
      )}

      <div className="shell">
        <nav className="rail">
          <div className="rail-brand">
            <Image src="/ZoikoMail_Logo_DarkBG_PNG.png" width={400} height={100} className="h-10 w-auto" alt="Zoiko Mail" priority />
          </div>
          <RailMenu current={page} onNavigate={setPage} />
        </nav>

        <div className="body">
          <div className="topbar" data-app-header>
            <button className="menubtn" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              ☰
            </button>
            <div style={{ position: "relative", flex: 1, maxWidth: 420, marginLeft: 16, minWidth: 0 }}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setGlobOpen(false);
              }}
            >
              <div className="gsearch" style={{ flex: 1, maxWidth: "none", marginLeft: 0 }}>
                <span>{globLoading ? <Spinner size="xs" /> : "⌕"}</span>
                <input
                  placeholder="Search tenants by name…"
                  value={globQ}
                  onChange={(e) => {
                    setGlobQ(e.target.value);
                    if (e.target.value.trim() === "") setGlobOpen(false);
                  }}
                  onFocus={() => {
                    if (globResults || globError) setGlobOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void runGlobalSearch(globQ);
                    if (e.key === "Escape") setGlobOpen(false);
                  }}
                />
              </div>
              {globOpen && (
                <div className="globdd">
                  {globError && <div className="gitem muted">{globError}</div>}
                  {globResults &&
                    (globResults.tenants.length === 0 ? (
                      <div className="gitem muted">No matches for “{globQ}”.</div>
                    ) : (
                      <div className="gh" style={{ paddingTop: 8 }}>Tenants</div>
                    ))}
                  {globResults &&
                    globResults.tenants.map((t) => (
                      <button key={t.id} className="gitem" onMouseDown={() => openGlobTenant(t.id)}>
                        <span className="gname">{t.name}</span>
                        <span className="gsub">
                          {t.planCode} · {t.mailboxes} mailboxes · {t.status}
                        </span>
                      </button>
                    ))}
                </div>
              )}
            </div>
            <div className="sp" />
            <ThemeToggle />
            <span className={`pill ${isPlatform ? "violet" : "accent"}`}>
              {isPlatform ? "Platform (staff)" : "Support member"}
            </span>
            <div className="who">
              <div className="avatar">P</div>
              <div>
                <b>Support Staff</b>
                <span>Staff Console</span>
              </div>
              <button className="btn sm" onClick={() => logout.mutate()}>
                Log out
              </button>
            </div>
          </div>

          <main>
          {/* Keyed by the active page so this container remounts on every page
              switch and the .page entrance animation replays — a real, smooth
              transition instead of an instant swap. */}
          <div className="page" key={page}>
            <div className="pagehd">
              <div>
                <h1>{PAGES.find((p) => p.id === page)?.label}</h1>
                <p>
                  {page === "public-alet"
                    ? "What the anonymous website chatbot may say, and who approved it."
                    : "Fleet-wide visibility across every tenant, provider account, and background job."}
                </p>
              </div>
            </div>

            {/* Only the first load shows the loader: the live refresh reloads
                this every minute, and the overview stays up while it does. */}
            {page === "overview" &&
              (overviewLoading && !overview ? (
                <BrandLoader variant="panel" label="Loading the fleet overview" onRetry={loadOverview} />
              ) : overviewError ? (
                <LoadErr error={overviewError} onRetry={loadOverview} />
              ) : (
                <OverviewPage data={overview} onOpenTenant={openTenant} onOpenTickets={() => setPage("tickets")} />
              ))}
            {page === "tickets" && <TicketsPage mode="staff" />}
            {page === "tenants" && (
              <TenantsPage
                initialOpenTenant={pendingTenant}
                onConsumed={() => setPendingTenant(null)}
              />
            )}
            {page === "tokens" && <TokensPage />}
            {page === "suppressions" && <SuppressionsPage />}
            {page === "jobs" && <JobsPage />}
            {page === "provider-events" && <ProviderEventsPage />}
            {page === "delivery-events" && <DeliveryEventsPage />}
            {page === "audit" && <AuditPage />}
            {page === "public-alet" && <PublicAletPage />}
          </div>
        </main>
        </div>
      </div>
    </div>
  );
}

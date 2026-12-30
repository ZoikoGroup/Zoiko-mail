"use client";

import { SHOW_COMING_SOON } from "@/lib/feature-flags";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { useMe } from "@/lib/auth-hooks";
import { useActions } from "@/lib/actions-hooks";
import { isLoggedIn, clearTokens } from "@/lib/auth-storage";
import type { MeResponse } from "@/lib/auth-api";
import { MEMBER_NAV, sectionsFor } from "@/lib/nav";
import { signInPath } from "@/lib/member-sign-in";
import { BrandLoader } from "@/components/ui/BrandLoader";
import { WelcomePage } from "@/components/welcome/WelcomePage";

/** Visitors get the welcome page; somebody signed in gets their dashboard. */
export default function HomePage() {
  // Only the browser knows, so neither is shown until it has been asked.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => setSignedIn(isLoggedIn()), []);
  if (signedIn === null) return <BrandLoader variant="screen" />;
  return signedIn ? <Dashboard /> : <WelcomePage />;
}

function Dashboard() {
  const router = useRouter();
  const { data, isError, error } = useMe();
  const me = data as MeResponse | undefined;
  const { data: actions = [], isPending: actionsPending } = useActions();

  useEffect(() => {
    if (isError) {
      const apiError = error as { status?: number; code?: string } | null;
      if (
        apiError?.status === 401 ||
        apiError?.code === "SESSION_SUPERSEDED" ||
        // Backend unreachable: the token cannot be validated, so there is
        // nothing to render the dashboard from. Go back to sign-in instead of
        // sitting on "Loading your workspace…" forever.
        apiError?.status === 0
      ) {
        clearTokens();
        router.replace(signInPath());
      }
    }
  }, [isError, error, router]);

  const active = actions.filter((a) => a.status === "OPEN" || a.status === "IN_PROGRESS").length;
  const sections = sectionsFor(MEMBER_NAV);

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        {/* Greeting */}
        <h1 className="font-editorial text-2xl sm:text-3xl font-normal tracking-tight text-[var(--ink)]">
          {me ? `Welcome back, ${me.displayName.split(" ")[0]}` : "Welcome back"}
        </h1>
        <p className="mt-1 text-sm text-[var(--ink3)]">
          {me ? (
            <>
              Signed in to{" "}
              <span className="font-medium text-[var(--ink2)]">{me.tenant.name}</span> as{" "}
              {me.membership.role}.
            </>
          ) : (
            "Loading your workspace…"
          )}
        </p>

        {/* Live stats */}
        <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat
            label="Active commitments"
            value={actionsPending ? <span className="zoi-skeleton my-1 block h-5 w-10 rounded" aria-hidden="true" /> : String(active)}
            href="/inbox"
          />
          <Stat label="Your role" value={me?.membership.role ?? "—"} />
          <Stat label="Workspace" value={me?.tenant.name ?? "—"} />
          <Stat label="Plan" value={me?.tenant.planCode ?? "—"} />
        </div>

        {/* Feature sections */}
        {sections.map((section) => (
          <section key={section} className="mt-10">
            <h2 className="font-mono-num text-[11px] font-semibold uppercase tracking-wider text-[var(--ink3)]">
              {section}
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {MEMBER_NAV.filter((n) => n.section === section && (SHOW_COMING_SOON || n.status === "live")).map((n) => {
                const Icon = n.icon;
                const live = n.status === "live";
                const card = (
                  <div
                    className={`flex h-full flex-col rounded-xl border bg-[var(--surface)] p-5 shadow-[var(--sh1)] transition ${
                      live
                        ? "border-[var(--border)] hover:border-[var(--accent)] hover:shadow-[var(--sh2)]"
                        : "border-dashed border-[var(--border)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg ${
                          live
                            ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                            : "bg-[var(--s3)] text-[var(--ink3)]"
                        }`}
                      >
                        <Icon className="h-5 w-5" />
                      </span>
                      {live ? (
                        <span className="zoiko-pill accent">Live</span>
                      ) : (
                        <span className="zoiko-pill nu">Coming soon</span>
                      )}
                    </div>
                    <h3
                      className={`mt-3 font-medium ${
                        live ? "text-[var(--ink)]" : "text-[var(--ink3)]"
                      }`}
                    >
                      {n.label}
                    </h3>
                    <p className="mt-1 flex-1 text-sm text-[var(--ink3)]">{n.desc}</p>
                    {live && (
                      <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-[var(--accent-ink)]">
                        Open <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </div>
                );
                return live ? (
                  <Link key={n.href} href={n.href} className="block">
                    {card}
                  </Link>
                ) : (
                  <div key={n.href} className="cursor-default">
                    {card}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
}

function Stat({ label, value, href }: { label: string; value: ReactNode; href?: string }) {
  const inner = (
    <div className="zoiko-stat">
      <div className="font-mono-num text-[10px] font-medium uppercase tracking-wider text-[var(--ink3)]">
        {label}
      </div>
      <div className="mt-1 truncate text-xl font-semibold text-[var(--ink)]">{value}</div>
    </div>
  );
  return href ? (
    <Link href={href} className="block transition hover:opacity-80">
      {inner}
    </Link>
  ) : (
    inner
  );
}

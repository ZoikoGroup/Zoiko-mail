"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { API_BASE } from "@/lib/config";
import { setTokens } from "@/lib/auth-storage";
import { USER_WORKSPACE_HREF } from "@/lib/workspace";

/**
 * SSO landing for the ZoikoDomains integration.
 *
 * ZoikoDomains redirects a customer here with a one-time ?ticket. We swap it
 * for a Member session at /auth/sso/exchange, store the tokens exactly as a
 * normal sign-in would, and send the customer to their webmail. The ticket is
 * single-use and short-lived, so a reload or a shared link simply fails here
 * rather than opening a second session.
 */
function SsoExchange() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return; // a ticket is single-use; never exchange twice
    ran.current = true;

    const ticket = params.get("ticket");
    if (!ticket) {
      setError("This sign-in link is missing its ticket.");
      return;
    }

    void (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/sso/exchange`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.success || !body?.data?.accessToken) {
          setError(
            body?.error?.message ??
              "This sign-in link has expired or has already been used. Open webmail again from ZoikoDomains."
          );
          return;
        }
        setTokens(body.data.accessToken, body.data.refreshToken);
        router.replace(USER_WORKSPACE_HREF);
      } catch {
        setError("Could not reach Zoiko Mail. Please try again.");
      }
    })();
  }, [params, router]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f6f8fc] px-6 dark:bg-[#0b1530]">
      <div className="w-full max-w-sm rounded-xl border border-[#e2e8f0] bg-white p-8 text-center shadow-sm dark:border-slate-700 dark:bg-[#0e1a38]">
        {error ? (
          <>
            <h1 className="text-lg font-semibold text-[#1a2b4a] dark:text-slate-100">Sign-in link not valid</h1>
            <p className="mt-2 text-sm text-[#5b6b85] dark:text-slate-300">{error}</p>
          </>
        ) : (
          <>
            <div
              className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-[#1a68d4] border-t-transparent"
              aria-hidden
            />
            <p className="mt-4 text-sm text-[#5b6b85] dark:text-slate-300">Signing you in to Zoiko Mail…</p>
          </>
        )}
      </div>
    </main>
  );
}

export default function SsoPage() {
  return (
    <Suspense fallback={null}>
      <SsoExchange />
    </Suspense>
  );
}

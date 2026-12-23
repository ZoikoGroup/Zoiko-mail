"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MICROSOFT_AUTH_CHANNEL } from "@/lib/microsoft-auth";

/**
 * Where Microsoft sends the sign-in popup back to.
 *
 * It does nothing with the code itself: it hands the query string to the
 * sign-in page that opened it (lib/microsoft-auth.ts holds the state, nonce
 * and PKCE verifier needed to use it) and closes. Same-origin only, both ways.
 */
export default function MicrosoftCallbackPage() {
  const [orphaned, setOrphaned] = useState(false);

  useEffect(() => {
    const message = { type: MICROSOFT_AUTH_CHANNEL, search: window.location.search };

    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(MICROSOFT_AUTH_CHANNEL);
      channel.postMessage(message);
      channel.close();
    }
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(message, window.location.origin);
    }

    // Strip the code from the address bar and history straight away.
    window.history.replaceState(null, "", window.location.pathname);

    const close = window.setTimeout(() => {
      window.close();
      // Still here: opened directly rather than as the popup.
      window.setTimeout(() => setOrphaned(true), 300);
    }, 150);
    return () => window.clearTimeout(close);
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f2f4f8] px-6 text-center dark:bg-[#060d1f]">
      {orphaned ? (
        <div className="max-w-sm space-y-4">
          <p className="text-base text-[#33415e] dark:text-slate-300">
            This window was meant to close on its own. You can close it and return to Zoiko Mail.
          </p>
          <Link href="/login" className="font-semibold text-[#1a68d4] hover:underline dark:text-[#7cb0ff]">
            Back to sign in
          </Link>
        </div>
      ) : (
        <div className="flex items-center gap-3 text-[#33415e] dark:text-slate-300" role="status">
          <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-[#1a68d4]/30 border-t-[#1a68d4]" />
          Completing sign-in…
        </div>
      )}
    </main>
  );
}

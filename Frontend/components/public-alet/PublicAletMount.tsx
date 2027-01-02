"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { TOKENS_CHANGED_EVENT, getAccessToken } from "@/lib/auth-storage";
import { ChatBoundary, HelpLink } from "./ChatBoundary";

// Its own chunk, fetched after the page, so it never slows a page down and a
// failure to load it leaves the page alone.
const PublicAlet = dynamic(() => import("./PublicAlet"), { ssr: false });

/** The sign-in pages. The chat is there for somebody who cannot get in. */
const SIGN_IN = ["/login", "/login/admin"];

/**
 * The public pages, besides the welcome page visitors get at "/", which shows
 * the chat itself. The steps after a password (codes, invitations, choosing a
 * workspace) are left alone.
 */
const PAGES = ["/help", "/privacy", "/terms", "/accessibility", ...SIGN_IN];

/**
 * The signed-in product. It is the same public chat there: it knows nothing
 * about the account, is given no sign-in token and cannot open the mailbox.
 */
const APP = /^\/(?:$|(?:mail|owner|admin|account|contacts|inbox|notifications|threads)(?:\/|$))/;

/** Who is signed in to a workspace: an id that keeps one person's history from another's. */
function personOf(token: string | null): string | null {
  try {
    const { sub, userId } = JSON.parse(atob(token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: string; userId?: string };
    return sub ?? userId ?? "member";
  } catch {
    return token ? "member" : null;
  }
}

export function PublicChat({ inlineOnPhones }: { inlineOnPhones?: boolean }) {
  return (
    <ChatBoundary instead={<HelpLink />}>
      <PublicAlet inlineOnPhones={inlineOnPhones} />
    </ChatBoundary>
  );
}

export function PublicAletMount() {
  const pathname = usePathname();
  const inApp = APP.test(pathname);
  // Only the browser knows, and signing in or out changes it.
  const [person, setPerson] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setPerson(personOf(getAccessToken()));
    read();
    window.addEventListener(TOKENS_CHANGED_EVENT, read);
    return () => window.removeEventListener(TOKENS_CHANGED_EVENT, read);
  }, [pathname]);

  if (PAGES.includes(pathname)) return <PublicChat inlineOnPhones={SIGN_IN.includes(pathname)} />;
  if (!inApp || !person) return null;
  // No link in its place if it fails: the app has its own Help.
  return (
    <ChatBoundary instead={null}>
      <PublicAlet key={person} inApp person={person} />
    </ChatBoundary>
  );
}

"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { ChatBoundary, HelpLink } from "./ChatBoundary";

// Its own chunk, fetched after the page, so it never slows a page down and a
// failure to load it leaves the page alone.
const PublicAlet = dynamic(() => import("./PublicAlet"), { ssr: false });

/** The sign-in pages. The chat is there for somebody who cannot get in. */
const SIGN_IN = ["/login", "/login/admin"];

/**
 * The public pages, besides the welcome page visitors get at "/", which shows
 * the chat itself. Nowhere else: the signed-in product has its own Alet, and
 * the steps after a password (codes, invitations, choosing a workspace) are
 * left alone.
 */
const PAGES = ["/help", "/privacy", "/terms", "/accessibility", ...SIGN_IN];

export function PublicChat({ inlineOnPhones }: { inlineOnPhones?: boolean }) {
  return (
    <ChatBoundary instead={<HelpLink />}>
      <PublicAlet inlineOnPhones={inlineOnPhones} />
    </ChatBoundary>
  );
}

export function PublicAletMount() {
  const pathname = usePathname();
  return PAGES.includes(pathname) ? <PublicChat inlineOnPhones={SIGN_IN.includes(pathname)} /> : null;
}

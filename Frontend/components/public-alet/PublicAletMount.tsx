"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

// Its own chunk, fetched after the page, so it never slows a page down and a
// failure to load it leaves the page alone.
const PublicAlet = dynamic(() => import("./PublicAlet"), { ssr: false });

/**
 * The pages an anonymous visitor can open, and only those. Inside the product
 * there is already a signed-in Alet; showing this one there would invite
 * people to ask it about their mail.
 */
const PAGES = ["/login", "/login/admin", "/login/member", "/help", "/privacy", "/terms", "/accessibility"];

export function PublicAletMount() {
  const pathname = usePathname();
  return PAGES.includes(pathname) ? <PublicAlet inlineOnPhones={pathname.startsWith("/login")} /> : null;
}

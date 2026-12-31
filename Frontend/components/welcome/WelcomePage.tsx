"use client";

import Link from "next/link";
import { authBodyFont, authDisplayFont } from "@/components/auth/layout/fonts";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { PublicChat } from "@/components/public-alet/PublicAletMount";
import { ThemeSwitcher } from "@/components/theme/ThemeSwitcher";
import { MEMBER_SIGN_IN_PATH } from "@/lib/member-sign-in";

const LINKS = [
  { href: "/help", label: "Help" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/accessibility", label: "Accessibility" },
];

const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#060d1f]";
const button = `inline-flex min-h-[48px] items-center justify-center rounded-[10px] px-6 text-base font-semibold transition ${focus}`;

/**
 * What a visitor sees at "/" before signing in, with the public chat on it.
 * It promises nothing about features or prices: those come from the guides.
 */
export function WelcomePage() {
  return (
    <div
      className={`${authDisplayFont.variable} ${authBodyFont.variable} flex min-h-screen flex-col bg-white text-[#0a2e57] antialiased [font-family:var(--font-auth-body),system-ui,sans-serif] dark:bg-[#060d1f] dark:text-slate-100`}
    >
      <header className="border-b border-[#ccdaea] dark:border-white/10">
        <div className="mx-auto flex w-full max-w-[1320px] flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-10">
          <BrandLogo size="h-5 sm:h-7" className="text-sm" priority />
          <div className="flex items-center gap-3">
            <ThemeSwitcher />
            <Link href={MEMBER_SIGN_IN_PATH} className={`${button} min-h-[44px] bg-[#176bcd] px-5 text-[15px] text-white hover:bg-[#125ab0]`}>
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col justify-center px-5 py-12 sm:px-10">
        <p className="text-sm font-semibold uppercase tracking-wide text-[#176bcd] dark:text-[#8ab8f5]">Business email, made accountable</p>
        <h1 className="mt-4 max-w-[13em] text-4xl font-extrabold leading-[1.15] tracking-tight [font-family:var(--font-auth-display),system-ui,sans-serif] sm:text-6xl">
          Turn email into clearer next steps.
        </h1>
        <p className="mt-6 max-w-[34em] text-lg leading-8 text-[#4a6583] dark:text-slate-300">
          Understand how Zoiko Mail works, and how it handles security, before you sign in.
        </p>
        <div className="mt-9 flex flex-wrap gap-3">
          <Link href={MEMBER_SIGN_IN_PATH} className={`${button} bg-[#176bcd] text-white hover:bg-[#125ab0]`}>
            Sign in to Zoiko Mail
          </Link>
          <Link href="/help" className={`${button} border-2 border-[#176bcd] text-[#176bcd] hover:bg-[#e9f3ff] dark:border-[#8ab8f5] dark:text-[#8ab8f5] dark:hover:bg-white/5`}>
            Get help
          </Link>
        </div>
      </main>

      {/* Room on the right for the chat button. */}
      <footer className="mx-auto w-full max-w-[1320px] px-5 pb-8 pr-24 sm:px-10">
        <nav aria-label="Legal and help" className="flex flex-wrap gap-x-6 gap-y-1 text-[15px] text-[#4a6583] dark:text-slate-300">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} className={`inline-flex min-h-[44px] items-center rounded hover:underline ${focus}`}>
              {link.label}
            </Link>
          ))}
        </nav>
      </footer>

      <PublicChat />
    </div>
  );
}

"use client";

import { ReactNode } from "react";
import Link from "next/link";

export type AuthTab = "login" | "register" | "reset";

const TABS: { value: AuthTab; label: string }[] = [
  { value: "login", label: "Login" },
  { value: "register", label: "Register" },
  { value: "reset", label: "Reset Password" },
];

const FOOTER_LINKS = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/accessibility", label: "Accessibility" },
  { href: "/help", label: "Help" },
];

interface AuthContainerProps {
  children: ReactNode;
  /**
   * The Login / Register / Reset Password strip. Only the main sign-in page
   * passes it; single-purpose screens (Member sign-in, workspace setup)
   * render the card without it.
   */
  tabs?: {
    active: AuthTab;
    onSelect: (tab: AuthTab) => void;
    /** The tabs to show, in order. Defaults to all three. */
    available?: AuthTab[];
  };
}

export default function AuthContainer({ children, tabs }: AuthContainerProps) {
  return (
    // grow + shrink-0 (flex: 1 0 auto): fills the column when the form is
    // short, and grows with the form when it is taller than the window, so
    // the column scrolls. `flex-1 lg:min-h-full` replaced the item's
    // content-based minimum with the column height, which clamped the card
    // to the window and let the form surface spill out past its border.
    <div
      data-auth-card
      className="flex w-full max-w-[590px] shrink-0 grow flex-col rounded-[28px] bg-white shadow-[0_30px_70px_-40px_rgba(16,42,94,0.35)] ring-1 ring-[#e7ebf2] dark:bg-[#0b1530] dark:shadow-none dark:ring-white/10"
    >
      {tabs && <Tabs {...tabs} />}

      {/* The form surface: a card within the card, as in the design. */}
      <div
        className={`mx-3 rounded-[22px] border border-[#eef1f6] bg-white px-5 py-7 shadow-[0_12px_32px_-22px_rgba(16,42,94,0.28)] sm:mx-[22px] sm:px-[42px] sm:py-9 dark:border-white/[0.06] dark:bg-[#0e1a38] dark:shadow-none ${tabs ? "" : "mt-3 sm:mt-[22px]"}`}
      >
        {children}
      </div>

      <footer className="mt-auto flex flex-col items-center gap-3 px-6 pb-6 pt-8 text-sm text-[#4a5875] sm:flex-row sm:justify-between sm:px-8 sm:pb-8 xl:text-[15px] dark:text-slate-400">
        <nav aria-label="Legal and help" className="flex flex-wrap items-center justify-center gap-y-1">
          {FOOTER_LINKS.map((link, index) => (
            <span key={link.href} className="flex items-center">
              {index > 0 && (
                <span aria-hidden className="mx-2.5 text-[#9aa6bd] dark:text-slate-600">
                  •
                </span>
              )}
              <Link
                href={link.href}
                className="rounded transition-colors hover:text-[#1a68d4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 dark:hover:text-[#7cb0ff]"
              >
                {link.label}
              </Link>
            </span>
          ))}
        </nav>
        <p className="whitespace-nowrap">© {new Date().getFullYear()} Zoiko Tech Inc.</p>
      </footer>
    </div>
  );
}

function Tabs({ active, onSelect, available }: NonNullable<AuthContainerProps["tabs"]>) {
  const tabs = available ? TABS.filter((tab) => available.includes(tab.value)) : TABS;
  return (
    <div role="tablist" aria-label="Account" className="flex px-5 pt-5 sm:px-10 sm:pt-6">
      {tabs.map((tab, index) => {
        const selected = tab.value === active;
        return (
          <div key={tab.value} className="flex flex-1 items-center">
            {/* The design's hairline sits only before Reset Password. */}
            {tab.value === "reset" && index > 0 && (
              <span aria-hidden className="h-5 w-px bg-[#dfe4ec] dark:bg-white/10" />
            )}
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelect(tab.value)}
              className={`relative flex-1 whitespace-nowrap px-2 pb-[18px] pt-1 text-[15px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 sm:text-[17px] ${
                selected
                  ? "font-semibold text-[#1a68d4] dark:text-[#7cb0ff]"
                  : "font-medium text-[#1d2a47] hover:text-[#1a68d4] dark:text-slate-300 dark:hover:text-[#7cb0ff]"
              }`}
            >
              {tab.label}
              <span
                aria-hidden
                className={`absolute inset-x-0 bottom-0 h-[3px] rounded-full bg-[#1a68d4] transition-opacity dark:bg-[#5b9bff] ${selected ? "opacity-100" : "opacity-0"}`}
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}

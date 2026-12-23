"use client";

import { CSSProperties, ReactNode } from "react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { ThemeSwitcher } from "@/components/theme/ThemeSwitcher";
import AuthShowcase from "./AuthShowcase";
import { authBodyFont, authDisplayFont } from "./fonts";

interface AuthLayoutProps {
  children: ReactNode;
}

/**
 * The auth screens use the brand blue while the rest of the app stays teal.
 * Shared inputs read their focus colour from this variable (teal when unset),
 * so the account page's change-password form is unaffected.
 */
const AUTH_THEME = { "--auth-focus": "#1a68d4" } as CSSProperties;

export default function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <main
      style={AUTH_THEME}
      className={`${authDisplayFont.variable} ${authBodyFont.variable} min-h-screen bg-[#f2f4f8] text-[#0b1f4b] antialiased [font-family:var(--font-auth-body),system-ui,sans-serif] transition-colors duration-300 dark:bg-[#060d1f] dark:text-slate-100`}
    >
      {/* minmax(0, …) so neither column can be widened past its share by
          long content. 52/48 is the design's split. */}
      <div className="grid min-h-screen lg:grid-cols-[minmax(0,52fr)_minmax(0,48fr)]">
        <AuthShowcase />

        {/* The form column scrolls on its own on short screens, so the
            showcase stays put beside it. */}
        <section className="flex min-h-screen flex-col items-center px-4 py-5 sm:px-8 lg:h-screen lg:overflow-y-auto lg:px-[4.5%] lg:py-3.5">
          {/* The showcase, and the logo and theme switcher in it, is hidden
              below lg, so both move above the card. */}
          <div className="mb-5 mt-1 flex w-full max-w-[590px] items-center justify-between gap-4 px-1 lg:hidden">
            <BrandLogo size="h-5 sm:h-6" className="text-sm" priority />
            <ThemeSwitcher />
          </div>
          {children}
        </section>
      </div>
    </main>
  );
}

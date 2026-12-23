"use client";

import { KeyboardEvent, useEffect, useRef, useState } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";

import { applyThemePref, readThemePref, type ThemePref } from "@/lib/theme";

const LOCAL_EVENT = "zoiko:theme-change";

const OPTIONS: { value: ThemePref; label: string; icon: LucideIcon }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

/**
 * Light / Dark / System, as one segmented control.
 *
 * Built on lib/theme, so it stores exactly what the no-flash script in
 * app/layout.tsx reads: "light", "dark", or nothing for System. While System
 * is chosen it also follows the device live, so switching the OS to dark
 * mode updates an open page without a reload, and a choice made in another
 * tab is picked up here too.
 *
 * Keyboard: one tab stop; the arrow keys move and select, as in any radio
 * group.
 */
export function ThemeSwitcher({ className = "" }: { className?: string }) {
  // null until mounted: the server cannot know the saved choice, and
  // guessing would flash the wrong segment on hydration.
  const [pref, setPref] = useState<ThemePref | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setPref(readThemePref());

    // Another tab changed the theme.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "theme" && event.key !== null) return;
      const next = readThemePref();
      setPref(next);
      applyThemePref(next);
    };
    // Another switcher on this page changed it (`storage` only fires in
    // other tabs). The sign-in layout mounts two: one per breakpoint.
    const onLocal = () => setPref(readThemePref());

    window.addEventListener("storage", onStorage);
    window.addEventListener(LOCAL_EVENT, onLocal);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(LOCAL_EVENT, onLocal);
    };
  }, []);

  // Follow the device only while System is the choice.
  useEffect(() => {
    if (pref !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => applyThemePref("system");
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [pref]);

  const choose = (next: ThemePref) => {
    setPref(next);
    applyThemePref(next);
    window.dispatchEvent(new Event(LOCAL_EVENT));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const current = OPTIONS.findIndex((option) => option.value === (pref ?? "system"));
    const nextIndex = (current + step + OPTIONS.length) % OPTIONS.length;
    choose(OPTIONS[nextIndex].value);
    buttons.current[nextIndex]?.focus();
  };

  const selectedIndex = OPTIONS.findIndex((option) => option.value === pref);

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      onKeyDown={onKeyDown}
      className={`relative inline-flex h-9 items-center rounded-full border border-[#dfe4ec] bg-[#f4f6fa] p-[3px] dark:border-white/10 dark:bg-white/[0.04] ${className}`}
    >
      {/* The sliding thumb, so the change reads as one motion rather than
          two segments blinking. Hidden until the saved choice is known. */}
      <span
        aria-hidden
        className={`absolute bottom-[3px] left-[3px] top-[3px] w-[30px] rounded-full bg-white shadow-[0_1px_3px_rgba(16,42,94,0.18),0_0_0_1px_rgba(16,42,94,0.06)] transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none dark:bg-[#1c2b4f] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4),0_0_0_1px_rgba(255,255,255,0.06)] ${selectedIndex < 0 ? "opacity-0" : "opacity-100"}`}
        style={{ transform: `translateX(${Math.max(selectedIndex, 0) * 30}px)` }}
      />
      {OPTIONS.map(({ value, label, icon: Icon }, index) => {
        const selected = pref === value;
        // With nothing selected yet, keep System reachable by Tab.
        const tabbable = selected || (pref === null && value === "system");
        return (
          <button
            key={value}
            ref={(el) => {
              buttons.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`${label} theme`}
            title={label}
            tabIndex={tabbable ? 0 : -1}
            onClick={() => choose(value)}
            className={`relative z-10 flex h-[28px] w-[30px] items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/50 ${
              selected
                ? "text-[#1a68d4] dark:text-[#7cb0ff]"
                : "text-[#6b7891] hover:text-[#1d2a47] dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            <Icon className="h-[15px] w-[15px]" strokeWidth={2} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

export default ThemeSwitcher;

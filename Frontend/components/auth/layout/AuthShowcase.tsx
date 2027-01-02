"use client";

import Image from "next/image";
import { Cloud, Mail, ShieldCheck, Users } from "lucide-react";

import { BrandLogo } from "@/components/brand/BrandLogo";
import { ThemeSwitcher } from "@/components/theme/ThemeSwitcher";

const FEATURES = [
  { icon: Users, label: "Workspaces & Collaboration", filled: false },
  // The design shows the shield solid, the others as outlines.
  { icon: ShieldCheck, label: "Advanced Security", filled: true },
  { icon: Mail, label: "Secure Communication", filled: false },
  { icon: Cloud, label: "Any Device Anywhere", filled: false },
];

/**
 * The left half of the sign-in screens: brand, headline, the four product
 * pillars, over the office photo. Shown from lg up.
 *
 * The photo is anchored to the bottom so the laptop and phone stay in frame
 * as the panel's proportions change; only sky is cropped. A light wash from
 * the top left keeps the copy crisp over it, as in the design. Dark mode
 * dims the photo and lays navy over it rather than swapping images, so both
 * themes show the same scene.
 */
export default function AuthShowcase() {
  return (
    <aside className="relative hidden h-screen overflow-hidden bg-[#e8f0f9] lg:sticky lg:top-0 lg:block dark:bg-[#060f27]">
      {/* On short screens the panel is proportionally wider, so a bottom-
          anchored photo rose until the laptop sat behind the tagline. There
          the frame extends below the panel, trimming desk instead, which
          keeps the laptop where the design has it. */}
      <div className="absolute inset-x-0 bottom-0 top-0 [@media(max-height:900px)]:-bottom-[14%]">
        <Image
          src="/login-hero.png"
          alt=""
          fill
          priority
          quality={90}
          sizes="52vw"
          className="object-cover object-[50%_100%] transition-[filter] duration-300 dark:brightness-[0.42] dark:contrast-[1.08] dark:saturate-[0.85]"
        />
      </div>

      {/* Readability washes. Light: a soft white glow behind the copy that
          lets the skyline show through on the right. Dark: navy from the
          left, fading out over the laptop. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(100deg,rgba(246,249,253,0.8)_0%,rgba(246,249,253,0.6)_30%,rgba(246,249,253,0.18)_56%,rgba(246,249,253,0)_72%)] dark:bg-[linear-gradient(100deg,rgba(6,15,39,0.95)_0%,rgba(6,15,39,0.82)_36%,rgba(6,15,39,0.45)_64%,rgba(6,15,39,0.2)_100%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[44%] bg-[linear-gradient(180deg,rgba(246,249,253,0.55)_0%,rgba(246,249,253,0)_100%)] dark:bg-[linear-gradient(180deg,rgba(6,15,39,0.7)_0%,rgba(6,15,39,0)_100%)]"
      />

      <div className="relative z-10 flex h-full flex-col px-[7%] pt-[6.3vh]">
        <div className="flex items-center justify-between gap-4">
          {/* The same original logo in both themes; see BrandLogo. */}
          <BrandLogo size="h-[clamp(1.6rem,1.85vw,2.2rem)]" className="text-[clamp(0.9rem,1vw,1.15rem)]" priority />
          {/* Top of the screen, opposite the logo: visible at every height
              without scrolling. */}
          <ThemeSwitcher className="shadow-[0_6px_18px_-10px_rgba(16,42,94,0.35)] backdrop-blur-md" />
        </div>

        <h1 className="mt-[8.5vh] text-[clamp(2.6rem,3.78vw,4.5rem)] font-extrabold leading-[1.02] tracking-[-0.04em] text-[#0b1f4b] [font-family:var(--font-auth-display),system-ui,sans-serif] dark:text-white">
          Secure email for a more
          <span className="block text-[#1a63d1] dark:text-[#5b9bff]">productive world.</span>
        </h1>

        <p className="mt-[1.9vh] max-w-[38rem] text-[clamp(1rem,1.17vw,1.4rem)] leading-[1.55] text-[#33415e] dark:text-slate-300">
          Business email that turns communication into accountable work.
          <br />
          Compliant. Connected. Built for what&apos;s next.
        </p>

        <ul className="mt-[4.2vh] grid max-w-[40rem] grid-cols-2 gap-x-[1.5vw] gap-y-[1.6vh]">
          {FEATURES.map(({ icon: Icon, label, filled }) => (
            <li
              key={label}
              className="flex h-[clamp(2.75rem,4.4vh,3rem)] items-center gap-3 rounded-full bg-white/90 pl-1.5 pr-4 shadow-[0_10px_30px_-12px_rgba(16,42,94,0.35)] ring-1 ring-white backdrop-blur-md dark:bg-[#0b1530]/80 dark:shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)] dark:ring-white/10"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#e7effc] text-[#1a63d1] dark:bg-blue-500/15 dark:text-[#7cb0ff]">
                <Icon className="h-[18px] w-[18px]" strokeWidth={2} fill={filled ? "currentColor" : "none"} fillOpacity={filled ? 0.18 : undefined} aria-hidden />
              </span>
              <span className="truncate text-[clamp(0.875rem,1vw,1.125rem)] text-[#14244a] dark:text-slate-100">
                {label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

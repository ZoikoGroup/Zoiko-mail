"use client";

import { useState } from "react";
import {
  MicrosoftSignInCancelled,
  microsoftSignInConfigured,
  signInWithMicrosoft,
} from "@/lib/microsoft-auth";

/**
 * "Continue with Microsoft", styled as the sign-in page's provider row (the
 * same surface as the Google row beneath it).
 *
 * Always shown, as in the design. Until NEXT_PUBLIC_MICROSOFT_CLIENT_ID is set
 * a click explains that it is not set up yet rather than failing silently.
 */

/** Microsoft's four-square mark, in its brand colours. */
function MicrosoftMark() {
  return (
    <svg className="h-[21px] w-[21px] shrink-0 sm:h-[23px] sm:w-[23px]" viewBox="0 0 21 21" aria-hidden focusable="false">
      <rect x="0" y="0" width="10" height="10" fill="#F25022" />
      <rect x="11" y="0" width="10" height="10" fill="#7FBA00" />
      <rect x="0" y="11" width="10" height="10" fill="#00A4EF" />
      <rect x="11" y="11" width="10" height="10" fill="#FFB900" />
    </svg>
  );
}

interface MicrosoftSignInButtonProps {
  onSuccess: (idToken: string) => void;
  /** Problems on Microsoft's side (blocked popup, failed exchange). */
  onError: (message: string) => void;
  disabled?: boolean;
  label?: string;
}

export default function MicrosoftSignInButton({
  onSuccess,
  onError,
  disabled,
  label = "Continue with Microsoft",
}: MicrosoftSignInButtonProps) {
  const [pending, setPending] = useState(false);

  const start = () => {
    if (pending || disabled) return;
    // Shown as designed even before the Entra app is registered, but it says
    // so plainly instead of opening a popup that cannot succeed.
    if (!microsoftSignInConfigured) {
      onError("Microsoft sign-in isn't set up for Zoiko Mail yet. Sign in with your email and password, or continue with Google.");
      return;
    }
    setPending(true);
    // Called synchronously from the click so the popup is not blocked.
    signInWithMicrosoft()
      .then(onSuccess)
      .catch((error: unknown) => {
        if (error instanceof MicrosoftSignInCancelled) return;
        onError(error instanceof Error ? error.message : "Microsoft sign-in failed. Please try again.");
      })
      .finally(() => setPending(false));
  };

  return (
    <button
      type="button"
      onClick={start}
      disabled={disabled || pending}
      aria-busy={pending}
      className="group flex h-14 w-full items-center gap-4 rounded-lg border border-[#d6dce7] bg-white pl-5 pr-5 text-left sm:gap-6 sm:pl-6 text-base font-medium text-[#0f1f44] transition-[border-color,background-color,box-shadow] hover:border-[#b9c3d4] hover:bg-[#f8fafd] focus-visible:border-[#1a68d4] focus-visible:shadow-[0_0_0_3px_rgba(26,104,212,0.16)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:h-[62px] sm:text-[17px] dark:border-slate-700 dark:bg-[#0b1530] dark:text-slate-100 dark:hover:border-slate-600 dark:hover:bg-white/[0.03]"
    >
      <span className="flex w-8 justify-center">
        {pending ? (
          <span aria-hidden className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-[#1a68d4]/30 border-t-[#1a68d4]" />
        ) : (
          <MicrosoftMark />
        )}
      </span>
      {pending ? "Waiting for Microsoft…" : label}
      <svg className="ml-auto h-4 w-4 text-[#1d2a47] transition-transform group-hover:translate-x-0.5 dark:text-slate-400" viewBox="0 0 16 16" fill="none" aria-hidden>
        <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

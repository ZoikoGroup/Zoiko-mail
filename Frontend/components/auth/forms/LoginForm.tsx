"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { ApiError } from "@/lib/api-client";
import { clearSignOutNotice, peekSignOutNotice } from "@/lib/auth-storage";
import { useLogin, useGoogleLogin, useMicrosoftLogin } from "@/lib/auth-hooks";
import { CONSOLE_SIGN_IN_PATH, MEMBER_SIGN_IN_PATH } from "@/lib/member-sign-in";

import {
  FormInput,
  PasswordInput,
  GoogleSignInButton,
  MicrosoftSignInButton,
} from "@/components/auth";

/**
 * Which sign-in this form is.
 *
 * - "member" (/login): every method asks for the Member workspace, and the
 *   server answers with a Member session or a refusal. Never a console.
 * - "console" (/login/admin): Owners, Admins and Zoiko staff. Every method
 *   asks for a console: the Owner, Admin or Support console the account's
 *   role and mailbox allow (behind MFA), or the staff console, or a refusal.
 *   Never the Member workspace.
 */
export type LoginAudience = "member" | "console";

interface LoginFormProps {
  audience: LoginAudience;
  /** Switches the card to the Register tab, in place. */
  onRegister: () => void;
  onForgotPassword: () => void;
}

type FormErrors = {
  email?: string;
  password?: string;
};

const COPY: Record<LoginAudience, { title: string; subtitle: string }> = {
  member: {
    title: "Welcome back!",
    subtitle: "Sign in to your Zoiko Mail mailbox.",
  },
  console: {
    title: "Admin console",
    subtitle: "Sign in as a workspace owner, admin or Zoiko staff.",
  },
};

export default function LoginForm({
  audience,
  onRegister,
  onForgotPassword,
}: LoginFormProps) {
  const memberOnly = audience === "member";
  // Sent with every way of signing in, so the server opens only what this
  // page may open.
  const workspace = memberOnly ? ("MEMBER" as const) : ("CONSOLE" as const);
  const copy = COPY[audience];
  const loginMutation = useLogin();
  const googleLoginMutation = useGoogleLogin();
  const microsoftLoginMutation = useMicrosoftLogin();

  // "Remember me for 30 days": unticked keeps the standard 7-day session.
  // Sent with every way of signing in on this form, not only the password.
  const [rememberMe, setRememberMe] = useState(false);
  // Failures on Microsoft's side, before our API is involved (a blocked
  // popup, a failed code exchange).
  const [providerError, setProviderError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    email: "",
    password: "",
    tenantId: "",
  });

  const [errors, setErrors] =
    useState<FormErrors>({});

  const handleChange = (
    field: keyof typeof formData,
    value: string
  ) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));

    setErrors((prev) => ({
      ...prev,
      [field]: undefined,
    }));
  };

  const validate = () => {
    const newErrors: FormErrors = {};

    if (!formData.email.trim()) {
      newErrors.email = "Email is required.";
    } else if (
      !/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(
        formData.email
      )
    ) {
      newErrors.email =
        "Please enter a valid email.";
    }

    if (!formData.password) {
      newErrors.password =
        "Password is required.";
    }

    setErrors(newErrors);

    return Object.keys(newErrors).length === 0;
  };

  const onSubmit = (
    e: React.FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();

    if (!validate()) return;

    dismissSignOutNotice();
    resetOtherAttempts("password");
    loginMutation.mutate({
      email: formData.email,
      password: formData.password,
      tenantId:
        formData.tenantId || undefined,
      ...(workspace ? { workspace } : {}),
      ...(rememberMe ? { rememberMe: true } : {}),
    });
  };

  /**
   * One error region for the whole form: starting a new attempt clears what
   * the previous method left behind, so a stale Google error cannot sit above
   * a password attempt that is still in flight.
   */
  const resetOtherAttempts = (method: "password" | "google" | "microsoft") => {
    setProviderError(null);
    if (method !== "password") loginMutation.reset();
    if (method !== "google") googleLoginMutation.reset();
    if (method !== "microsoft") microsoftLoginMutation.reset();
  };

  // Why the previous session ended, when it ended for a reason worth hearing:
  // signing into another workspace ends this one, and an unexplained return to
  // this form reads as a fault.
  //
  // Read without consuming, so a remount still finds it.
  //
  // This form can mount more than once for a single sign-out: two guards can
  // each redirect to /login. A consuming read meant the first mount ate the
  // message and the second rendered nothing, so the explanation appeared only
  // sometimes. It is dropped instead when the person acts on it, below.
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);
  useEffect(() => {
    setSignOutNotice(peekSignOutNotice());
  }, []);

  /** Once they try to sign in, the explanation has done its job. */
  const dismissSignOutNotice = () => {
    clearSignOutNotice();
    setSignOutNotice(null);
  };

  const describe = (error: unknown) =>
    error instanceof ApiError ? error.message : error ? "Something went wrong." : null;

  const errorMessage =
    describe(loginMutation.error) ??
    describe(googleLoginMutation.error) ??
    describe(microsoftLoginMutation.error) ??
    providerError;

  const busy =
    loginMutation.isPending || googleLoginMutation.isPending || microsoftLoginMutation.isPending;

  return (
    <>
      {/* ================================================
          HEADER
      ================================================= */}

      <header>
        <h1 className="text-[2.25rem] font-extrabold leading-[1.1] tracking-[-0.03em] text-[#0b1f4b] [font-family:var(--font-auth-display),system-ui,sans-serif] sm:text-[2.75rem] xl:text-[3.05rem] xl:tracking-[-0.025em] dark:text-white">
          {copy.title}
        </h1>
        <p className="mt-2.5 text-base text-[#5a6782] sm:text-lg xl:text-[19px] dark:text-slate-400">
          {copy.subtitle}
        </p>
      </header>

      <form onSubmit={onSubmit} noValidate className="mt-7 space-y-5 sm:mt-9 xl:mt-10">
        <FormInput
          appearance="refined"
          label="Email address"
          type="email"
          autoComplete="username"
          inputMode="email"
          placeholder="name@company.com"
          value={formData.email}
          onChange={(e) => handleChange("email", e.target.value)}
          error={errors.email}
        />

        <PasswordInput
          appearance="refined"
          label="Password"
          autoComplete="current-password"
          placeholder="Enter your password"
          value={formData.password}
          onChange={(e) => handleChange("password", e.target.value)}
          error={errors.password}
        />

        <div className="flex items-center justify-between gap-4">
          <label className="flex cursor-pointer select-none items-center gap-3 text-[15px] text-[#1d2a47] dark:text-slate-300">
            {/* Drawn rather than native: the native box ignores the theme
                and rendered as a white square on the dark card. */}
            <span className="relative flex h-[22px] w-[22px] shrink-0">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="peer h-full w-full cursor-pointer appearance-none rounded-[5px] border border-[#c3ccdb] bg-white transition-colors checked:border-[#1a68d4] checked:bg-[#1a68d4] hover:border-[#9fb0c9] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[#1a68d4]/25 dark:border-slate-600 dark:bg-[#0b1530] dark:checked:border-[#2f7bea] dark:checked:bg-[#2f7bea]"
              />
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden
                className="pointer-events-none absolute inset-0 m-auto h-3.5 w-3.5 text-white opacity-0 transition-opacity peer-checked:opacity-100"
              >
                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span>Remember me for 30 days</span>
          </label>

          <button
            type="button"
            onClick={onForgotPassword}
            className="rounded text-[15px] text-[#1a68d4] transition hover:text-[#1453ad] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 dark:text-[#7cb0ff] dark:hover:text-[#a3c8ff]"
          >
            Forgot password?
          </button>
        </div>

        {errorMessage && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            {errorMessage}
          </div>
        )}

        {/* Not an error: nothing went wrong, the rule is one workspace at a
            time. Styled as information so it does not read as a failure, and
            hidden as soon as the user has a real error to look at. */}
        {!errorMessage && signOutNotice && (
          <div role="status" className="rounded-lg border border-[#dbe5f5] bg-[#f3f7fd] px-4 py-3 text-sm text-[#33415e] dark:border-slate-700 dark:bg-white/[0.03] dark:text-slate-300">
            {signOutNotice}
          </div>
        )}

        {/* =====================================================
            Login Button
        ====================================================== */}

        <button
          type="submit"
          disabled={busy}
          aria-busy={loginMutation.isPending}
          className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-lg bg-[#1a68d4] text-[17px] font-semibold text-white shadow-[0_10px_22px_-10px_rgba(26,104,212,0.75)] transition-[background-color,box-shadow,transform] duration-150 hover:bg-[#1659bb] hover:shadow-[0_14px_26px_-10px_rgba(26,104,212,0.8)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[#1a68d4]/35 focus-visible:ring-offset-2 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none sm:h-[58px] sm:text-lg xl:text-[19px] dark:bg-[#2f7bea] dark:hover:bg-[#3d87f2] dark:focus-visible:ring-offset-[#0e1a38]"
        >
          {loginMutation.isPending && (
            <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          )}
          {loginMutation.isPending ? "Signing in…" : "Log In"}
        </button>
      </form>

      {/* =====================================================
          Other ways in
      ====================================================== */}

      <div className="mb-6 mt-8 flex items-center gap-4 sm:mb-8 sm:mt-10" role="presentation">
        <span className="h-px flex-1 bg-[#e3e7ee] dark:bg-white/10" />
        <span className="text-sm text-[#5a6782] sm:text-[15px] dark:text-slate-400">or continue with</span>
        <span className="h-px flex-1 bg-[#e3e7ee] dark:bg-white/10" />
      </div>

      {/* Provider failures surface through `errorMessage` above, alongside
          password failures, so the form has one error region rather than two
          that can disagree. Each hook owns the destination, and on the Member
          page each asks for the Member workspace exactly as the password
          does, so no way in can reach a console from here. */}
      <div className="space-y-3.5">
        {/* Works once an Entra app is registered (NEXT_PUBLIC_MICROSOFT_CLIENT_ID). */}
        <MicrosoftSignInButton
          onSuccess={(idToken) => {
            dismissSignOutNotice();
            resetOtherAttempts("microsoft");
            microsoftLoginMutation.mutate({ idToken, rememberMe, workspace });
          }}
          onError={(message) => {
            resetOtherAttempts("microsoft");
            setProviderError(message);
          }}
          disabled={busy}
        />
        <GoogleSignInButton
          appearance="row"
          onSuccess={(idToken) => {
            dismissSignOutNotice();
            resetOtherAttempts("google");
            googleLoginMutation.mutate({ idToken, rememberMe, workspace });
          }}
          disabled={busy}
        />
      </div>

      {/* =====================================================
          Register Link
      ====================================================== */}
      {/* Switches the card to the Register tab in place: no navigation. */}
      <p className="mt-7 text-center text-[15px] text-[#1d2a47] sm:mt-8 sm:text-base dark:text-slate-300">
        New to Zoiko Mail?{" "}
        <button type="button" onClick={onRegister} className={TEXT_LINK}>
          Register
        </button>
      </p>

      {/* The other sign-in, set apart below a hairline: a quiet pointer, not
          a fourth way in, so it never competes with the form above. */}
      <div className="mt-6 border-t border-[#eef1f6] pt-5 text-center sm:mt-7 dark:border-white/[0.07]">
        <Link
          href={memberOnly ? CONSOLE_SIGN_IN_PATH : MEMBER_SIGN_IN_PATH}
          // Wraps as two centred lines on narrow screens, never mid-phrase:
          // the question, then the action with its arrow.
          className="group inline-flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 rounded text-sm text-[#5a6782] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 dark:text-slate-400"
        >
          <span>{memberOnly ? "Owner, admin or Zoiko staff?" : "Just need your mailbox?"}</span>
          {/* Not laid out between flex items; keeps the accessible name
              "… staff? Admin console sign-in" rather than run together. */}{" "}
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-[#1d2a47] transition-colors group-hover:text-[#1a68d4] dark:text-slate-200 dark:group-hover:text-[#7cb0ff]">
            {memberOnly ? "Admin console sign-in" : "Member sign-in"}
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" strokeWidth={2.2} aria-hidden />
          </span>
        </Link>
      </div>
    </>
  );
}

const TEXT_LINK =
  "rounded font-semibold text-[#1a68d4] transition-colors hover:text-[#1453ad] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 dark:text-[#7cb0ff] dark:hover:text-[#a3c8ff]";

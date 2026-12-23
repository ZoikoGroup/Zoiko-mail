"use client";

import { useState } from "react";

import { ApiError } from "@/lib/api-client";
import { useRegister, useGoogleLogin, useMicrosoftLogin } from "@/lib/auth-hooks";

import { FormInput, PasswordInput, GoogleSignInButton, MicrosoftSignInButton } from "..";
import type { LoginAudience } from "./LoginForm";

type FormErrors = {
  displayName?: string;
  email?: string;
  tenantName?: string;
  password?: string;
  confirmPassword?: string;
};

interface RegisterFormProps {
  /**
   * The page the tab is on. "member" (/login): the account joins the
   * workspaces that invited it, in the Member workspace, and the Google and
   * Microsoft buttons sign in only to a Member workspace. "console"
   * (/login/admin): it joins as an Owner, Admin or Support seat or creates a
   * workspace, and the buttons open a console.
   */
  audience: LoginAudience;
  onBackToLogin: () => void;
  onSuccess: (
    pendingToken: string,
    email: string,
    tenantName: string,
    planCode: string
  ) => void;
}

/**
 * "Register", shown in place of the sign-in form on the same card.
 *
 * Laid out to match LoginForm (same header, fields, button and provider rows)
 * so switching tabs changes the content, not the design. The flow itself is
 * unchanged: an email code next, then either joining the workspaces that
 * invited this address or creating a new one.
 */
export default function RegisterForm({
  audience,
  onBackToLogin,
  onSuccess,
}: RegisterFormProps) {
  const memberPage = audience === "member";
  const workspace = memberPage ? ("MEMBER" as const) : ("CONSOLE" as const);
  const registerMutation = useRegister(workspace);
  const googleLoginMutation = useGoogleLogin();
  const microsoftLoginMutation = useMicrosoftLogin();
  // Failures on Microsoft's side, before our API is involved.
  const [providerError, setProviderError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    displayName: "",
    email: "",
    tenantName: "",
    planCode: "starter",
    password: "",
    confirmPassword: "",
  });

  const [errors, setErrors] = useState<FormErrors>({});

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

    if (!formData.displayName.trim()) {
      newErrors.displayName = "Your name is required.";
    }

    if (!formData.email.trim()) {
      newErrors.email = "Email is required.";
    } else if (
      !/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(formData.email)
    ) {
      newErrors.email = "Please enter a valid email.";
    }

    // Workspace name is optional: invited users join an existing workspace
    // instead of creating one, so they won't have a name to type.
    if (formData.tenantName.trim().length > 120) {
      newErrors.tenantName = "Workspace name must be at most 120 characters.";
    }

    if (!formData.password) {
      newErrors.password = "Password is required.";
    } else if (formData.password.length < 8) {
      newErrors.password = "Password must be at least 8 characters.";
    }

    if (!formData.confirmPassword) {
      newErrors.confirmPassword = "Please confirm your password.";
    } else if (formData.password !== formData.confirmPassword) {
      newErrors.confirmPassword = "Passwords do not match.";
    }

    setErrors(newErrors);

    return Object.keys(newErrors).length === 0;
  };

  /** One error region: a new attempt clears what the previous one left. */
  const resetOtherAttempts = (method: "password" | "google" | "microsoft") => {
    setProviderError(null);
    if (method !== "password") registerMutation.reset();
    if (method !== "google") googleLoginMutation.reset();
    if (method !== "microsoft") microsoftLoginMutation.reset();
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!validate()) return;

    resetOtherAttempts("password");
    const workspaceName = formData.tenantName.trim();
    const planCode = formData.planCode;

    registerMutation.mutate(
      {
        displayName: formData.displayName,
        email: formData.email,
        tenantName: workspaceName || "(joining an invited workspace)",
        planCode: formData.planCode,
        password: formData.password,
      },
      {
        onSuccess: (response) => {
          onSuccess(response.pendingToken, formData.email, workspaceName, planCode);
        },
      }
    );
  };

  const describe = (error: unknown) =>
    error instanceof ApiError ? error.message : error ? "Something went wrong." : null;

  const errorMessage =
    describe(registerMutation.error) ??
    describe(googleLoginMutation.error) ??
    describe(microsoftLoginMutation.error) ??
    providerError;

  const busy =
    registerMutation.isPending || googleLoginMutation.isPending || microsoftLoginMutation.isPending;

  return (
    <>
      <header>
        <h1 className="text-[2.25rem] font-extrabold leading-[1.1] tracking-[-0.03em] text-[#0b1f4b] [font-family:var(--font-auth-display),system-ui,sans-serif] sm:text-[2.75rem] xl:text-[3.05rem] xl:tracking-[-0.025em] dark:text-white">
          Create your account
        </h1>
        <p className="mt-2.5 text-base text-[#5a6782] sm:text-lg xl:text-[19px] dark:text-slate-400">
          Get started with your secure Zoiko Mail workspace.
        </p>
      </header>

      <form onSubmit={onSubmit} noValidate className="mt-7 space-y-5 sm:mt-9 xl:mt-10">
        <FormInput
          appearance="refined"
          label="Full name"
          autoComplete="name"
          placeholder="Your name"
          value={formData.displayName}
          onChange={(e) => handleChange("displayName", e.target.value)}
          error={errors.displayName}
        />

        <FormInput
          appearance="refined"
          label="Email address"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="name@company.com"
          value={formData.email}
          onChange={(e) => handleChange("email", e.target.value)}
          error={errors.email}
        />

        {/* Only the admin page creates workspaces; the Member page joins the
            ones that invited this address. */}
        {!memberPage && (
          <div>
            <FormInput
              appearance="refined"
              label="Workspace name (optional)"
              autoComplete="organization"
              placeholder="Your organisation"
              value={formData.tenantName}
              onChange={(e) => handleChange("tenantName", e.target.value)}
              error={errors.tenantName}
            />
            {!errors.tenantName && (
              <p className="mt-2 text-sm text-[#5a6782] dark:text-slate-400">
                Leave blank if you were invited to an existing workspace.
              </p>
            )}
          </div>
        )}

        {/* Side by side from sm up: the pair reads as one step and keeps the
            card about as tall as the sign-in form. */}
        <div className="grid gap-5 sm:grid-cols-2 sm:gap-4">
          <PasswordInput
            appearance="refined"
            label="Password"
            autoComplete="new-password"
            placeholder="8+ characters"
            value={formData.password}
            onChange={(e) => handleChange("password", e.target.value)}
            error={errors.password}
          />

          <PasswordInput
            appearance="refined"
            label="Confirm password"
            autoComplete="new-password"
            placeholder="Repeat password"
            value={formData.confirmPassword}
            onChange={(e) => handleChange("confirmPassword", e.target.value)}
            error={errors.confirmPassword}
          />
        </div>

        {errorMessage && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            {errorMessage}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          aria-busy={registerMutation.isPending}
          className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-lg bg-[#1a68d4] text-[17px] font-semibold text-white shadow-[0_10px_22px_-10px_rgba(26,104,212,0.75)] transition-[background-color,box-shadow,transform] duration-150 hover:bg-[#1659bb] hover:shadow-[0_14px_26px_-10px_rgba(26,104,212,0.8)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[#1a68d4]/35 focus-visible:ring-offset-2 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none sm:h-[58px] sm:text-lg xl:text-[19px] dark:bg-[#2f7bea] dark:hover:bg-[#3d87f2] dark:focus-visible:ring-offset-[#0e1a38]"
        >
          {registerMutation.isPending && (
            <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          )}
          {registerMutation.isPending ? "Creating your account…" : "Create account"}
        </button>
      </form>

      <div className="mb-6 mt-8 flex items-center gap-4 sm:mb-8 sm:mt-10" role="presentation">
        <span className="h-px flex-1 bg-[#e3e7ee] dark:bg-white/10" />
        <span className="text-sm text-[#5a6782] sm:text-[15px] dark:text-slate-400">or sign up with</span>
        <span className="h-px flex-1 bg-[#e3e7ee] dark:bg-white/10" />
      </div>

      <div className="space-y-3.5">
        <MicrosoftSignInButton
          label="Sign up with Microsoft"
          onSuccess={(idToken) => {
            resetOtherAttempts("microsoft");
            microsoftLoginMutation.mutate({ idToken, workspace });
          }}
          onError={(message) => {
            resetOtherAttempts("microsoft");
            setProviderError(message);
          }}
          disabled={busy}
        />
        <GoogleSignInButton
          appearance="row"
          label="Sign up with Google"
          onSuccess={(idToken) => {
            resetOtherAttempts("google");
            googleLoginMutation.mutate({ idToken, workspace });
          }}
          disabled={busy}
        />
      </div>

      <p className="mt-7 text-center text-[15px] text-[#1d2a47] sm:mt-8 sm:text-base dark:text-slate-300">
        Already have an account?{" "}
        <button
          type="button"
          onClick={onBackToLogin}
          className="rounded font-semibold text-[#1a68d4] transition-colors hover:text-[#1453ad] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 dark:text-[#7cb0ff] dark:hover:text-[#a3c8ff]"
        >
          Log in
        </button>
      </p>
    </>
  );
}

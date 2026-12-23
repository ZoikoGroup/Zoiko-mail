"use client";

import { useEffect, useState } from "react";
import { GoogleOAuthProvider } from "@react-oauth/google";

import AuthLayout from "./layout/AuthLayout";
import AuthContainer, { type AuthTab } from "./layout/AuthContainer";
import LoginForm, { type LoginAudience } from "./forms/LoginForm";
import RegisterForm from "./forms/RegisterForm";
import VerifyOtpForm from "./forms/VerifyOtpForm";
import JoinWorkspaceForm from "./forms/JoinWorkspaceForm";
import ForgotPasswordForm from "./forms/ForgotPasswordForm";
import ResetPasswordForm from "./forms/ResetPasswordForm";
import type { AuthStep } from "./types";

import type { PendingInvitation } from "@/lib/auth-api";
import { useCreateWorkspace } from "@/lib/auth-hooks";
import { setSignOutNotice } from "@/lib/auth-storage";
import { GOOGLE_CLIENT_ID } from "@/lib/config";

/** A Member-page registration with nothing to join: there is no Member workspace to open yet. */
const NO_INVITATION_NOTICE =
  "Your email is verified, but no workspace has invited this address yet. Ask your workspace administrator for an invitation, or create your own workspace from the admin console sign-in.";

const TITLES: Record<LoginAudience, string> = {
  member: "Sign In | Zoiko Mail",
  console: "Admin Sign In | Zoiko Mail",
};

/**
 * The sign-in screen, in one of two audiences.
 *
 * - "member" is /login: signing in opens the Member workspace only.
 * - "console" is /login/admin: the Owner, Admin and staff sign-in.
 *
 * Both carry the same card with Login, Register and Reset Password tabs that
 * switch in place, without navigating, and honour `?step=register` and
 * `?step=forgotPassword`. The audience decides what any of them may open:
 * registering on /login joins the inviting workspaces in the Member
 * workspace (it never creates one, which would open the Owner console);
 * registering on /login/admin joins as an Owner, Admin or Support seat, or
 * creates a workspace.
 */
export default function AuthScreen({ audience }: { audience: LoginAudience }) {
  useEffect(() => {
    document.title = TITLES[audience];
  }, [audience]);

  const [step, setStep] = useState<AuthStep>("login");
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("step");
    if (requested === "forgotPassword") setStep("forgotPassword");
    else if (requested === "register") setStep("register");
  }, []);

  const [pendingToken, setPendingToken] = useState("");
  const [verificationEmail, setVerificationEmail] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const createWorkspace = useCreateWorkspace();
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspacePlan, setWorkspacePlan] = useState("starter");
  // Invitations found for the registering email — non-empty means the
  // account should join an existing workspace (ADMIN/MEMBER) instead of
  // creating a new one as OWNER.
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);

  const renderStep = () => {
    switch (step) {
      case "login":
        return (
          <LoginForm
            audience={audience}
            onRegister={() => setStep("register")}
            onForgotPassword={() => setStep("forgotPassword")}
          />
        );

      case "register":
        return (
          <RegisterForm
            audience={audience}
            onBackToLogin={() => setStep("login")}
            onSuccess={(token, email, tenantName, planCode) => {
              setPendingToken(token);
              setVerificationEmail(email);
              setWorkspaceName(tenantName);
              setWorkspacePlan(planCode);
              setStep("verifyOtp");
            }}
          />
        );

      case "verifyOtp":
        return (
          <VerifyOtpForm
            token={pendingToken}
            email={verificationEmail}
            onBack={() => setStep("register")}
            onSuccess={(newToken, pendingInvitations) => {
              if (pendingInvitations.length > 0) {
                // Invited account → join as ADMIN/MEMBER.
                setPendingToken(newToken);
                setInvitations(pendingInvitations);
                setStep("joinWorkspace");
                return;
              }
              // No invitations. The Member page opens the Member workspace
              // only, and creating a workspace would open the Owner console,
              // so it explains instead and goes back to signing in.
              if (audience === "member") {
                setSignOutNotice(NO_INVITATION_NOTICE);
                setStep("login");
                return;
              }
              // Admin page → own workspace as Owner.
              createWorkspace.mutate(
                {
                  token: newToken,
                  tenantName: workspaceName,
                  planCode: workspacePlan,
                },
                { onError: () => alert("Couldn't finish setting up your account. Please try again.") }
              );
            }}
          />
        );

      case "joinWorkspace":
        return (
          <JoinWorkspaceForm
            token={pendingToken}
            invitations={invitations}
            onBack={() => setStep("login")}
          />
        );

      case "forgotPassword":
        return (
          <ForgotPasswordForm
            onBackToLogin={() => setStep("login")}
            onSuccess={(email) => {
              setResetEmail(email);
              setStep("resetPassword");
            }}
          />
        );

      case "resetPassword":
        return (
          <ResetPasswordForm
            email={resetEmail}
            onBackToLogin={() => setStep("login")}
            onSuccess={() => setStep("login")}
          />
        );

      default:
        return null;
    }
  };

  // Which tab the current step belongs to. Sign-up's follow-on steps stay
  // under Register, and the code-entry step under Reset Password, so the
  // strip always says where in the flow the person is.
  const activeTab: AuthTab =
    step === "forgotPassword" || step === "resetPassword"
      ? "reset"
      : step === "login"
        ? "login"
        : "register";

  const selectTab = (tab: AuthTab) => {
    if (tab === activeTab) return;
    setStep(tab === "login" ? "login" : tab === "register" ? "register" : "forgotPassword");
  };

  return (
    // Google's sign-in client script is only needed for the login/register
    // forms, so the provider lives here rather than in the root layout.
    // That keeps every other route (dashboards, support console, …) free of
    // an extra third-party script fetch on startup.
    <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
      <AuthLayout>
        <AuthContainer tabs={{ active: activeTab, onSelect: selectTab }}>
          {renderStep()}
        </AuthContainer>
      </AuthLayout>
    </GoogleOAuthProvider>
  );
}

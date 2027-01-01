"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  login,
  googleLogin,
  microsoftLogin,
  register,
  logout,
  logoutAll,
  changePassword,
  getMe,
  getProfile,
  updateProfile,
  verifyOtp,
  resendOtp,
  createWorkspace,
  joinWorkspace,
  forgotPassword,
  resetPassword,
  fetchMfaStatus,
  beginMfaEnrolment,
  confirmMfaEnrolment,
  regenerateMfaRecoveryCodes,
  disableMfa,

  type LoginInput,
  type RegisterInput,
  type ChangePasswordInput,
  type UpdateProfileInput,

  type VerifyOtpInput,
  type ResendOtpInput,
  type CreateWorkspaceInput,
  type JoinWorkspaceInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
} from "./auth-api";
import {
  clearPlatformToken,
  clearTokens,
  getPlatformToken,
  isLoggedIn,
  setSignOutNotice,
} from "./auth-storage";
import { AuthResponse, discardIssuedSession } from "./auth-api";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { resolveWorkspaceHref } from "./workspace";
import {
  CONSOLE_SIGN_IN_PATH,
  MEMBER_SIGN_IN_PATH,
  getSignInIntent,
  sessionWorkspace,
  signInPath,
  signInRefusal,
  type SignInIntent,
} from "./member-sign-in";
import { toast } from "@/components/ui/Toast";

export { sessionWorkspace };

// Server state (the logged-in user) lives in TanStack Query, keyed by ['me'].
export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: getMe,
    // enabled: isLoggedIn(), 
    enabled: isLoggedIn() && !getPlatformToken(), // don't call /auth/me for anonymous or staff sessions
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Maps a backend AuthState onto a destination. Shared by password login and
 * Google login — both return the identical state union, so duplicating this
 * would guarantee the two paths drift apart.
 *
 * `signedInHref` overrides where a signed-in user lands. No caller sets it
 * today: every sign-in, password or Google, routes on the role the backend
 * assigned, so authenticating one way cannot reach a workspace the other
 * would not. Kept as a parameter because the alternative — a second copy of
 * this dispatch for one differing line — is what let the two paths drift
 * before, sending Google sign-ins to a dead end on NO_WORKSPACE.
 */
/**
 * Where a sign-in lands — and the point at which the previous account's data
 * stops existing in this tab.
 *
 * The cache is cleared here rather than in each caller because every way into
 * the product funnels through this function: password, Google, workspace
 * creation, workspace join. One of them forgetting is the whole failure.
 *
 * `useLogout` already clears on the way out, which covers somebody who signs
 * out deliberately. It does not cover the two ways a session actually ends in
 * practice — it expires, or the person simply navigates to /login — and in
 * both of those the QueryClient survives with the last account's rows in it.
 * `staleTime` is 60s and `refetchOnWindowFocus` is off, so the next account
 * would render the previous one's members, mailboxes and domains immediately
 * and without a single request, for up to a minute.
 *
 * The server is not the problem here: every one of those endpoints is
 * tenant-scoped and answers correctly. The stale rows never come back over
 * the wire — they are already in the tab.
 */
export function routeAuthState(
  data: AuthResponse,
  router: AppRouterInstance,
  opts?: { signedInHref?: string; queryClient?: { clear: () => void } }
): void {
  // Before routing, so nothing renders between the clear and the navigation.
  opts?.queryClient?.clear();

  // A sign-in ends in what its page may open, or back on that page: the
  // Member workspace from /login, an Owner, Admin, Support or staff console
  // from /login/admin. This is the step every later route of the flow passes
  // through (the workspace picker, the second factor, an invitation), so a
  // session the page may not open is dropped here and never routed to,
  // whatever the caller stored first.
  const refusal = signInRefusal(data);
  if (refusal) {
    clearTokens();
    clearPlatformToken();
    void discardIssuedSession(data);
    setSignOutNotice(refusal);
    router.replace(getSignInIntent() === "CONSOLE" ? CONSOLE_SIGN_IN_PATH : MEMBER_SIGN_IN_PATH);
    return;
  }

  let href: string;

  if (data.state === "STAFF_CONSOLE") {
    href = "/support";
  } else if (data.state === "SIGNED_IN") {
    // Routed on the workspace the server bound this session to, not on the
    // role. They agree for a fresh sign-in — password and Google both bind
    // to the console the role implies — and the scope is what survives a
    // demotion, so a reduced account stays on the console it opened for.
    href = opts?.signedInHref ?? resolveWorkspaceHref(sessionWorkspace(data));
  } else if (data.state === "WORKSPACE_SELECTION") {
    if (typeof window !== "undefined") {
      sessionStorage.setItem("zoiko.selection_token", data.selectionToken ?? "");
      sessionStorage.setItem("zoiko.selection_workspaces", JSON.stringify(data.workspaces ?? []));
    }
    href = "/select-workspace";
  } else if (data.state === "ACCOUNT_SUSPENDED" || data.state === "ACCOUNT_DISABLED") {
    href = `/auth-status?state=${data.state}`;
  } else if (data.state === "MEMBERSHIP_SUSPENDED") {
    // A suspended member (incl. ZoikoDomains-managed customers) must not see the internal
    // workspace name — not on the page and not in the URL.
    href = `/auth-status?state=${data.state}`;
  } else if (
    data.state === "WORKSPACE_SUSPENDED" ||
    data.state === "WORKSPACE_DELETING"
  ) {
    href = `/auth-status?state=${data.state}&workspace=${encodeURIComponent(data.workspace?.name ?? "")}`;
  } else if (data.state === "EMAIL_VERIFICATION_REQUIRED") {
    if (typeof window !== "undefined") {
      sessionStorage.setItem("zoiko.pending_token", data.pendingToken ?? "");
      sessionStorage.setItem("zoiko.pending_email", data.user?.email ?? "");
    }
    href = "/verify-email";
  } else if (data.state === "INVITATION_PENDING") {
    if (typeof window !== "undefined") {
      sessionStorage.setItem("zoiko.invite_pending_token", data.pendingToken ?? "");
      sessionStorage.setItem("zoiko.invite_pending_list", JSON.stringify(data.invitations ?? []));
      sessionStorage.removeItem("pendingInvitationToken");
    }
    const names = (data.invitations ?? []).map((w: { name: string }) => w.name).join(",");
    href = `/auth-status?state=INVITATION_PENDING${names ? `&invitations=${encodeURIComponent(names)}` : ""}`;
  } else if (
    data.state === "MFA_REQUIRED" ||
    data.state === "MFA_ENROLLMENT_REQUIRED"
  ) {
    // AC-002 stops a privileged sign-in until a second factor is proved. The
    // challenge token is all the account holds at this point — there is no
    // session — so it goes to its own route, outside ProtectedRoute, for the
    // same reason /create-workspace does.
    if (typeof window !== "undefined") {
      sessionStorage.setItem("zoiko.mfa_token", data.mfaToken ?? "");
      sessionStorage.setItem("zoiko.mfa_state", data.state);
      sessionStorage.setItem("zoiko.mfa_email", data.user?.email ?? "");
      sessionStorage.setItem("zoiko.mfa_reason", data.requiredBecause ?? "");
    }
    href = "/verify-mfa";
  } else if (data.state === "NO_WORKSPACE") {
    // Every brand-new Google signup lands here: the account exists and is
    // verified, but it belongs to no workspace yet, so there is nothing to
    // sign in to until one is created. The backend attaches a pending token
    // for exactly that, and /auth/create-workspace is the only thing that
    // accepts it.
    //
    // Not /owner/onboarding: that sits behind ProtectedRoute, which requires a
    // session this state does not have yet, so it bounces straight back to
    // /login. Not /login either — the sign-in happens there, so replacing the
    // same URL re-renders without remounting and a step on that page would
    // never appear. /create-workspace is its own route for both reasons.
    if (typeof window !== "undefined") {
      sessionStorage.setItem("zoiko.workspace_token", data.pendingToken ?? "");
      sessionStorage.setItem("zoiko.workspace_email", data.user?.email ?? "");
    }
    href = "/create-workspace";
  } else {
    href = signInPath();
  }

  if (data.state === "STAFF_CONSOLE" || data.state === "SIGNED_IN") announceSignIn();
  router.replace(href);
}

/**
 * "Login Successful", for the two states that mean a session now exists:
 * every way in (password, Google, the workspace picker, the second factor)
 * reaches one of them only here, and only once the server has issued the
 * session. A challenge, a picker or a suspended account is not a sign-in and
 * says nothing. One id for all of them, so the toast can never stack. It shows
 * for 2 seconds once the workspace it leads to is on screen (see Toaster).
 */
function announceSignIn(): void {
  toast.show({ id: "login-success", type: "success", title: "Login Successful", duration: 2000 });
}

/**
 * What a Google or Microsoft sign-in sends. `workspace: "MEMBER"` comes from
 * the Member sign-in page and gets a Member session or a refusal; anything
 * else is the admin sign-in, which gets a console or a refusal.
 */
interface ProviderLoginVariables {
  idToken: string;
  rememberMe?: boolean;
  workspace?: SignInIntent;
}

export function useLogin() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: (input: LoginInput) => login(input),
    onSuccess: async (data) => {
      // clear(), not invalidate(["me"]): invalidating one key leaves every
      // other cached list holding whichever account was signed in before.
      routeAuthState(data, router, { queryClient: qc });
    },
  });
}

/**
 * Google sign-in.
 *
 * Routes on the workspace the backend bound the session to, exactly as a
 * password sign-in does. Both methods open the same console for the same
 * account: the backend resolves the scope from the role, and the client
 * follows the scope — never the email, localStorage or a URL.
 *
 * A user in more than one workspace resolves to WORKSPACE_SELECTION here just
 * as they would with a password, so Google cannot skip the pick or carry a
 * session into a second workspace.
 *
 * Routing goes through routeAuthState rather than a local copy: this hook
 * previously carried its own dispatch, which sent NO_WORKSPACE to /login and
 * stranded every brand-new Google account back on the form it came from.
 */
export function useGoogleLogin() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: ({ idToken, rememberMe, workspace }: ProviderLoginVariables) =>
      googleLogin(idToken, rememberMe, workspace),

    onSuccess: async (data) => {
      // clear(), not invalidate(["me"]): invalidating one key leaves every
      // other cached list holding whichever account was signed in before.
      routeAuthState(data, router, { queryClient: qc });
    },
  });
}

/**
 * Microsoft sign-in. The same contract as Google: the server resolves the
 * account and its console, and routeAuthState follows what it returns.
 */
export function useMicrosoftLogin() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: ({ idToken, rememberMe, workspace }: ProviderLoginVariables) =>
      microsoftLogin(idToken, rememberMe, workspace),
    onSuccess: async (data) => {
      routeAuthState(data, router, { queryClient: qc });
    },
  });
}

/** `intent`: the page the Register tab is on (see register in auth-api). */
export function useRegister(intent: SignInIntent = "CONSOLE") {
  return useMutation({
    mutationFn: (input: RegisterInput) =>
      register(input, intent),
  });
}

export function useVerifyOtp() {
  return useMutation({
    mutationFn: (input: VerifyOtpInput) =>
      verifyOtp(input),
  });
}

export function useResendOtp() {
  return useMutation({
    mutationFn: (input: ResendOtpInput) =>
      resendOtp(input),
  });
}

// export function useCreateWorkspace() {
//   const qc = useQueryClient();
//   const router = useRouter();

//   return useMutation({
//     mutationFn: (
//       input: CreateWorkspaceInput
//     ) => createWorkspace(input),

//     onSuccess: async (data) => {
//       await qc.invalidateQueries({
//         queryKey: ["me"],
//       });

//       // Creating a workspace makes this account an Owner, and AC-002 requires
//       // a second factor before an Owner holds a session — so the response may
//       // be an enrolment challenge rather than a session. routeAuthState knows
//       // where each state goes; onboarding is only reachable once one exists.
//       const state = (data as { state?: string }).state;
//       if (state && state !== "SIGNED_IN") {
//         routeAuthState(data as unknown as AuthResponse, router, { queryClient: qc });
//         return;
//       }

//       // New workspace always needs onboarding
//       router.replace("/owner/onboarding");
//     },
//   });
// }

// After (lines 252–275, complete function)
export function useCreateWorkspace() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: (input: CreateWorkspaceInput) => createWorkspace(input),

    onSuccess: async (data) => {
      // Every outcome goes through routeAuthState. The workspace creator is an
      // Admin, which AC-002 still gates behind MFA, so the response may be an
      // enrolment challenge (→ /verify-mfa, which routes here again once a
      // session exists) or a session. A session lands on the console the
      // server bound it to — ADMIN → /admin — never a hard-coded route,
      // because the workspace guard signs out any session that opens a
      // console other than its own. routeAuthState also clears the query
      // cache, so no previous account's ["me"] survives the navigation.
      const auth = data as unknown as AuthResponse;
      routeAuthState(auth, router, {
        queryClient: qc,
        signedInHref: resolveWorkspaceHref(sessionWorkspace(auth) ?? "ADMIN"),
      });
    },
  });
}

// End of the invited-registration flow: accept the pending invitation and
// land in the joined workspace under the invited role (ADMIN → /admin,
// MEMBER → /inbox). The backend decides the role; never the client.
export function useJoinWorkspace() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: (input: JoinWorkspaceInput) => joinWorkspace(input),

    onSuccess: async (data) => {
      // An invitation can be to an Admin or Owner seat, which AC-002 gates the
      // same way a sign-in is gated, so every state goes through
      // routeAuthState. A session lands on the workspace the server bound it
      // to, as a sign-in does: an invited Admin whose mailbox is Member-only
      // joins in Member, and routing on the role sent them to /admin, whose
      // guard signed them straight out. routeAuthState also clears the cache
      // and applies the Member-only rule when the flow began at /login.
      const auth = data as unknown as AuthResponse;
      const state = (data as { state?: string }).state;
      routeAuthState(auth, router, {
        queryClient: qc,
        ...(state && state !== "SIGNED_IN"
          ? {}
          : {
              signedInHref: resolveWorkspaceHref(
                sessionWorkspace(auth) ??
                  (data as { session?: { membership?: { role?: string } } }).session?.membership?.role ??
                  data.membership?.role
              ),
            }),
      });
    },
  });
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: (input: ForgotPasswordInput) =>
      forgotPassword(input),
  });
}

export function useResetPassword() {
  return useMutation({
    mutationFn: (input: ResetPasswordInput) =>
      resetPassword(input),
  });
}

export function useChangePassword() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (input: ChangePasswordInput) =>
      changePassword(input),

    onSuccess: async () => {
      await qc.invalidateQueries({
        queryKey: ["me"],
      });
    },
  });
}

/** The signed-in account's own details (name, phone, time zone, language). */
export function useProfile() {
  return useQuery({
    queryKey: ["profile"],
    queryFn: getProfile,
    enabled: isLoggedIn() && !getPlatformToken(),
    staleTime: 60_000,
  });
}

/**
 * Saves the account's own details. ['me'] is refreshed too: the top bar and
 * the account menu show the display name from it.
 */
export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateProfileInput) => updateProfile(input),
    onSuccess: async (profile) => {
      qc.setQueryData(["profile"], profile);
      await qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

/**
 * Signing out returns to the sign-in page the session belongs to: the Member
 * sign-in from webmail, the console sign-in from an Owner, Admin or staff
 * console. Read from the page being left, before the cache is cleared.
 */
function signOutDestination(): string {
  return signInPath(typeof window !== "undefined" ? window.location.pathname : null);
}

export function useLogout() {
  const qc = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () => logout(),
    onSettled: () => {
      const destination = signOutDestination();
      qc.clear();
      router.replace(destination);
    },
  });
}
export function useLogoutAll() {
  const qc = useQueryClient();
  const router = useRouter();

  return useMutation({
    mutationFn: logoutAll,

    onSettled: () => {
      const destination = signOutDestination();
      qc.clear();
      router.replace(destination);
    },
  });
}

/**
 * "Switch workspace": sign out, with a note on the sign-in page saying why.
 *
 * Moving to another workspace means signing in again: a session is bound to
 * the workspace it was opened for, and the workspace picker needs the
 * selection token that only a sign-in issues. Linking straight to
 * /select-workspace (as the menus first did) found no token and bounced to
 * /login with no explanation. `switching` is true from the click until /login
 * takes over, for the caller to cover the screen with the loader.
 */
export function useSwitchWorkspace() {
  const logout = useLogout();
  const [switching, setSwitching] = useState(false);
  const switchWorkspace = () => {
    setSwitching(true);
    setSignOutNotice("To open another workspace, sign in again and choose it.");
    logout.mutate();
  };
  return { switching, switchWorkspace };
}

/* ── second factor, from the account screen ────────────────────────────── */
//
// Distinct from the challenge flow in app/verify-mfa: that one runs with an
// `mfaToken` for an account with no session yet, blocking a sign-in. These
// run with an ordinary session, for someone managing their own account.

export function useMfaStatus() {
  return useQuery({
    queryKey: ["mfa-status"],
    queryFn: fetchMfaStatus,
    enabled: isLoggedIn() && !getPlatformToken(),
    retry: false,
    staleTime: 30_000,
  });
}

/** Issue a secret. Not enrolled until a code proves the authenticator holds it. */
export function useBeginMfaEnrolment() {
  return useMutation({ mutationFn: () => beginMfaEnrolment() });
}

export function useConfirmMfaEnrolment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => confirmMfaEnrolment(code),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["mfa-status"] }),
        // The admin dashboard counts enrolled privileged accounts (AC-002).
        qc.invalidateQueries({ queryKey: ["admin-dashboard"] }),
        qc.invalidateQueries({ queryKey: ["members"] }),
      ]);
    },
  });
}

export function useRegenerateMfaRecoveryCodes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => regenerateMfaRecoveryCodes(code),
    // The remaining count changes, and the old codes stop working.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mfa-status"] }),
  });
}

export function useDisableMfa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => disableMfa(code),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["mfa-status"] }),
        qc.invalidateQueries({ queryKey: ["admin-dashboard"] }),
        qc.invalidateQueries({ queryKey: ["members"] }),
      ]);
    },
  });
}

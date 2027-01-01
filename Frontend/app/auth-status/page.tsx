"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";

import { useJoinWorkspace } from "@/lib/auth-hooks";
import { BrandLoader } from "@/components/ui/BrandLoader";
import { MEMBER_SIGN_IN_PATH, signInPath } from "@/lib/member-sign-in";

// Copy for each state we handle. Add more entries here later without
// creating new files or routes.
const STATE_CONFIG: Record<
  string,
  {
    title: string;
    message: string;
    supportNote?: string;
  }
> = {
  ACCOUNT_SUSPENDED: {
    title: "Your account is suspended",
    message:
      "Access to this account has been temporarily suspended. Contact support to resolve this and restore access.",
    supportNote: "This is usually resolvable — reach out and we'll sort it.",
  },
  ACCOUNT_DISABLED: {
    title: "This account is no longer active",
    message:
      "This account has been disabled and can no longer be used to sign in. If you believe this is a mistake, contact support.",
  },
  MEMBERSHIP_SUSPENDED: {
    title: "Your email has been suspended",
    message:
      "Your email access has been suspended. Please contact your admin to restore access.",
  },
  WORKSPACE_SUSPENDED: {
    title: "This workspace is suspended",
    message:
      "The workspace is currently suspended. Please contact your workspace owner or administrator to restore access.",
  },
  WORKSPACE_DELETING: {
    title: "This workspace is being deleted",
    message:
      "The workspace is scheduled for deletion. If this is a mistake, the workspace owner can cancel deletion within the grace period.",
  },
  INVITATION_PENDING: {
    title: "You have pending invitations",
    message:
      "Accept an invitation below to join the workspace. You can also use the acceptance link from your email.",
  },
};

/**
 * Workspace invitation as stashed by the login flow (useLogin).
 *
 * These are the server's WorkspaceOption objects verbatim, so the workspace
 * is `name` — `tenantName` is what the acceptance card used to read, and it
 * has never been a field on this payload, so every card rendered a blank
 * title where the workspace name belongs. The optional alias stays because
 * a session stashed before this shipped is still in someone's tab.
 */
interface StashedInvitation {
  membershipId: string;
  role: string;
  name?: string;
  tenantName?: string;
}

const SUPPORT_EMAIL = "support@zoiko.com";

/**
 * Acceptance UI for INVITATION_PENDING: the login flow stashes the
 * backend-issued pending token plus the invitation list; accepting calls
 * /auth/join-workspace (pending-token auth — no tenant session exists yet)
 * and continues into the joined workspace under the invited role.
 */
function useInvitationStash() {
  const [stash, setStash] = useState<{
    token: string;
    invitations: StashedInvitation[];
  } | null>(null);

  useEffect(() => {
    const t = sessionStorage.getItem("zoiko.invite_pending_token");
    const raw = sessionStorage.getItem("zoiko.invite_pending_list");
    if (!t || !raw) return;
    try {
      const parsed = JSON.parse(raw) as StashedInvitation[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        setStash({ token: t, invitations: parsed });
      }
    } catch {
      // Malformed stash — fall back to email-link acceptance only.
    }
  }, []);

  return stash;
}

function AuthStatusInner() {
  const params = useSearchParams();
  const state = params.get("state") ?? "";
  const workspace = params.get("workspace") ?? "";
  const invitations = params.get("invitations") ?? "";

  const inviteStash = useInvitationStash();
  // The sign-in page this flow started on, read after mount: it comes from
  // sessionStorage, which the server render cannot see.
  const [signInHref, setSignInHref] = useState(MEMBER_SIGN_IN_PATH);
  useEffect(() => setSignInHref(signInPath()), []);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  /**
   * Accept, through the same hook the sign-up flow uses.
   *
   * This was a hand-rolled fetch that read `json.data.accessToken` and
   * `json.data.membership.role`. The endpoint answers
   * `{ state, session: { accessToken, membership, ... } }`, so both were
   * undefined: no session was stored, and an admin invitee was routed by
   * `resolveWorkspaceHref(undefined)` — which falls back to the member home.
   * They landed one workspace short of where they were invited, holding no
   * token, and the guard there sent them to the sign-in page. Nothing about
   * the symptom pointed at this line.
   *
   * The identical mistake existed in lib/auth-api's joinWorkspace, which is
   * the tell: two hand-written readers of one response shape, both wrong the
   * same way. Sharing the hook is the fix that stops it coming back — it also
   * brings the MFA and suspended-account states, which this copy dropped on
   * the floor by assuming every join ends signed in.
   */
  const join = useJoinWorkspace();

  const handleAccept = useCallback(
    (invitation: StashedInvitation) => {
      if (!inviteStash || acceptingId) return;
      setAcceptingId(invitation.membershipId);
      setAcceptError(null);
      join.mutate(
        { token: inviteStash.token, membershipId: invitation.membershipId },
        {
          onSuccess: () => {
            sessionStorage.removeItem("zoiko.invite_pending_token");
            sessionStorage.removeItem("zoiko.invite_pending_list");
          },
          onError: (e) => {
            setAcceptError(
              e instanceof Error ? e.message : "Failed to accept the invitation"
            );
            setAcceptingId(null);
          },
        }
      );
    },
    [inviteStash, acceptingId, join]
  );

  const config = STATE_CONFIG[state];

  // Unknown state — send them back to login rather than showing a broken page.
  if (!config) {
    return (
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xl dark:border-slate-800 dark:bg-slate-950">
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Something went wrong</h1>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          We couldn&apos;t determine your account status. Please sign in again.
        </p>
        <Link
          href={signInHref}
          className="mt-6 inline-block rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700"
        >
          Back to sign in
        </Link>
      </div>
    );
  }

  // Workspace-level states show the workspace name (owner/admin facing). A suspended member
  // (which includes ZoikoDomains-managed customers) must not see the internal workspace name.
  const showWorkspace =
    (state === "WORKSPACE_SUSPENDED" || state === "WORKSPACE_DELETING") && workspace;
  const showSupport = state === "ACCOUNT_SUSPENDED" || state === "ACCOUNT_DISABLED";

  return (
    <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xl dark:border-slate-800 dark:bg-slate-950">
      {/* <div className="mb-8 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-teal-600 text-xl font-bold text-white">
          Z
        </div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Zoiko Mail</h1>
      </div> */}
      <div className="mb-8 text-center">
        <Image
          src="/ZoikoMail_Logo_DarkBG_PNG.png"
          width={400}
          height={100}
          className="mx-auto mb-4 h-12 w-auto"
          alt="Zoiko Mail"
          priority
        />
      </div>

      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{config.title}</h2>
        {showWorkspace && (
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Workspace: <span className="text-slate-900 dark:text-white">{workspace}</span>
          </p>
        )}

        {state === "INVITATION_PENDING" && inviteStash && (
          <div className="space-y-2">
            {inviteStash.invitations.map((invitation) => (
              <div
                key={invitation.membershipId}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900 dark:text-white">
                    {invitation.name ?? invitation.tenantName}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Invited as {invitation.role.toLowerCase()}
                  </p>
                </div>
                <button
                  onClick={() => handleAccept(invitation)}
                  disabled={acceptingId !== null}
                  className="shrink-0 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  {acceptingId === invitation.membershipId ? "Joining…" : "Accept"}
                </button>
              </div>
            ))}
            {acceptError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                {acceptError}
              </div>
            )}
          </div>
        )}
        {state === "INVITATION_PENDING" && !inviteStash && invitations && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium uppercase text-slate-500 dark:text-slate-400">
              Pending invitations
            </p>
            <ul className="mt-2 space-y-1 text-sm text-slate-900 dark:text-white">
              {invitations.split(",").map((name) => (
                <li key={name}>• {name}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-sm text-slate-500 dark:text-slate-400">{config.message}</p>
        {config.supportNote && (
          <p className="text-sm text-slate-500 dark:text-slate-400">{config.supportNote}</p>
        )}
      </div>

      <div className="mt-8 flex flex-col gap-3">
        {showSupport && (
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-block rounded-lg bg-teal-600 px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-teal-700"
          >
            Contact support
          </a>
        )}
        <Link
          href={signInHref}
          className="inline-block rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          Back to sign in
        </Link>
      </div>
    </div>
  );
}

export default function AuthStatusPage() {
  return (
    // Suspense boundary is required because useSearchParams() suspends
    // during static rendering — without this, next build errors out on
    // this route. Its fallback is what the server sends until the client
    // reads the URL: the full-screen loader, outside the padded frame so it
    // fills the viewport, rather than an empty page.
    <Suspense fallback={<BrandLoader label="Checking your account" />}>
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
        <AuthStatusInner />
      </div>
    </Suspense>
  );
}
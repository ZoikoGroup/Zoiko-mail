"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { API_BASE } from "@/lib/config";
import { useQueryClient } from "@tanstack/react-query";
import { routeAuthState } from "@/lib/auth-hooks";
import type { AuthResponse } from "@/lib/auth-api";
import { setTokens, setPlatformToken, setSignOutNotice } from "@/lib/auth-storage";
import { getSignInIntent, signInPath, signInRefusal } from "@/lib/member-sign-in";
import { BrandLoader } from "@/components/ui/BrandLoader";

// Matches the WorkspaceOption shape the backend returns in the login
// WORKSPACE_SELECTION response.
interface Workspace {
  id: string;
  name: string;
  planCode: string;
  role: string;
  membershipId: string;
  membershipStatus: string;
  tenantStatus: string;
  selectable: boolean;
}

export default function SelectWorkspacePage() {
  const router = useRouter();
  // Picking a second workspace is a change of account for every screen that
  // follows, so the first one's rows go before the navigation does.
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Read the stash left by useLogin's WORKSPACE_SELECTION branch. If someone
  // lands here directly with no stash, bounce to /login.
  useEffect(() => {
    const t = sessionStorage.getItem("zoiko.selection_token");
    const wRaw = sessionStorage.getItem("zoiko.selection_workspaces");
    if (!t || !wRaw) {
      router.replace(signInPath());
      return;
    }
    try {
      const parsed = JSON.parse(wRaw) as Workspace[];
      if (!Array.isArray(parsed) || parsed.length === 0) {
        router.replace(signInPath());
        return;
      }
      setToken(t);
      setWorkspaces(parsed);
      setReady(true);
    } catch {
      router.replace(signInPath());
    }
  }, [router]);

  const clearStash = useCallback(() => {
    sessionStorage.removeItem("zoiko.selection_token");
    sessionStorage.removeItem("zoiko.selection_workspaces");
  }, []);

  const handlePick = useCallback(
    async (ws: Workspace) => {
      if (!token || submitting) return;
      setSubmitting(true);
      setError(null);
      try {
        const res = await fetch(`${API_BASE}/auth/select-workspace`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selectionToken: token, tenantId: ws.id }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          // A spent sign-in cannot pick again, so there is nothing useful to
          // do on this screen. One sign-in opens one workspace: send them
          // back to do that rather than leaving them on a dead picker.
          if (json?.error?.code === "TOKEN_REUSED") {
            setSignOutNotice(
              json?.error?.message ??
                "That sign-in has already opened a workspace. Sign in again to switch workspace."
            );
            clearStash();
            router.replace(signInPath());
            return;
          }
          setError(json?.error?.message ?? "Failed to select workspace");
          setSubmitting(false);
          return;
        }
        const data = json.data;

        // Every state the server can answer with, dispatched by the helper
        // that already knows them all.
        //
        // This was a hand-rolled chain covering SIGNED_IN, STAFF_CONSOLE, the
        // suspended states and a re-selection, with everything else falling to
        // an `else` that sent the person back to /login. MFA_REQUIRED and
        // MFA_ENROLLMENT_REQUIRED were in that "everything else" — and they
        // are the *normal* answer here, because picking an Owner, Admin or
        // Support workspace is exactly what AC-002 stops for a second factor.
        // So choosing a workspace bounced straight back to the sign-in page,
        // which reads as "it did not redirect" rather than as a missing
        // branch.
        //
        // routeAuthState handles the MFA states, the suspended ones, the
        // staff console and SIGNED_IN, and it is what /login itself uses — so
        // selecting a workspace now lands wherever signing directly into that
        // workspace would.
        if (data.state === "WORKSPACE_SELECTION") {
          // The one state routeAuthState cannot help with: the pick did not
          // resolve, and the fresh list belongs to this screen rather than to
          // a new destination.
          sessionStorage.setItem("zoiko.selection_token", data.selectionToken ?? "");
          sessionStorage.setItem("zoiko.selection_workspaces", JSON.stringify(data.workspaces ?? []));
          setError("That workspace can no longer be selected. Please choose another.");
          setToken(data.selectionToken ?? null);
          setWorkspaces(data.workspaces ?? []);
          setSubmitting(false);
          return;
        }

        // A pick its sign-in page may not open (a console from /login, the
        // Member workspace from /login/admin) is never stored; routeAuthState
        // below revokes it and returns to that page.
        const refused = signInRefusal(data as AuthResponse) !== null;
        if (refused) {
          // Nothing to store.
        } else if (data.state === "SIGNED_IN") {
          // The session is nested; older callers read it off the top level and
          // stored nothing.
          const session = data.session ?? data;
          if (session.accessToken) {
            setTokens(session.accessToken, session.refreshToken);
          }
        } else if (data.state === "STAFF_CONSOLE" && data.platformToken) {
          setPlatformToken(data.platformToken);
        }

        clearStash();
        routeAuthState(data as AuthResponse, router, { queryClient });
      } catch (e) {
        setError("Network error, please try again.");
        setSubmitting(false);
      }
    },
    [token, submitting, clearStash, router]
  );

  const handleCancel = useCallback(() => {
    clearStash();
    router.replace(signInPath());
  }, [clearStash, router]);

  const handleAcceptInvitation = useCallback(
    async (ws: Workspace) => {
      if (!token || acceptingId) return;
      setAcceptingId(ws.membershipId);
      setError(null);
      try {
        // No tenant session exists during workspace selection, so
        // acceptance goes through the pending-token flow: selecting the
        // invited workspace returns INVITATION_PENDING + a short-lived
        // token, which /auth/join-workspace exchanges for a session.
        const selectRes = await fetch(`${API_BASE}/auth/select-workspace`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selectionToken: token, tenantId: ws.id }),
        });
        const selectJson = await selectRes.json();
        if (!selectRes.ok || !selectJson.success) {
          throw new Error(selectJson?.error?.message ?? "Failed to select workspace");
        }
        const inviteState = selectJson.data;
        if (inviteState.state !== "INVITATION_PENDING" || !inviteState.pendingToken) {
          throw new Error("This invitation can no longer be accepted here.");
        }

        // The join opens what the sign-in page may open, or is refused.
        const intent = getSignInIntent();
        const joinRes = await fetch(`${API_BASE}/auth/join-workspace`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${inviteState.pendingToken}`,
          },
          body: JSON.stringify({
            membershipId: ws.membershipId,
            ...(intent ? { workspace: intent } : {}),
          }),
        });
        const joinJson = await joinRes.json();
        if (!joinRes.ok || !joinJson.success) {
          throw new Error(joinJson?.error?.message ?? "Failed to accept invitation");
        }
        // { state, session } — the session is nested, never on the top level,
        // and the state may be a second-factor challenge for an Admin seat.
        const joined = joinJson.data as AuthResponse & {
          session?: { accessToken?: string; refreshToken?: string };
        };
        const joinRefused = signInRefusal(joined) !== null;
        if (!joinRefused && joined.state === "SIGNED_IN" && joined.session?.accessToken) {
          setTokens(joined.session.accessToken, joined.session.refreshToken);
        }
        clearStash();
        // Lands on the workspace the server bound the session to (and applies
        // the Member-only rule), not on the role.
        routeAuthState(joined, router, { queryClient });
      } catch (e: any) {
        setError(e?.message || "Failed to accept invitation");
        setAcceptingId(null);
      }
    },
    [token, acceptingId, clearStash, router, queryClient]
  );

  // No shell is on screen here, so both waits are the full-screen loader: the
  // first render (the same on server and client, before the stash is read, and
  // while a missing stash redirects to /login), and a workspace being opened.
  // Once a pick goes through, routeAuthState navigates and the destination's
  // own screen loader takes over without the logo blinking; a failed pick
  // brings the picker back with its error.
  if (!ready || !workspaces) {
    return <BrandLoader label="Loading your workspaces" />;
  }
  if (submitting || acceptingId) {
    return <BrandLoader label="Opening your workspace" />;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xl dark:border-slate-800 dark:bg-slate-950">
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

        <div className="mb-6 space-y-2">
          <h1 className="text-xl font-semibold text-slate-900 dark:text-white">
            Select a workspace
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            You have access to more than one workspace. Pick one to continue.
          </p>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="space-y-2">
          {workspaces.map((ws) => {
            const disabled = !ws.selectable || submitting;
            const reason = !ws.selectable
              ? ws.membershipStatus === "INVITED"
                ? "Invitation not yet accepted"
                : ws.membershipStatus === "SUSPENDED"
                ? "Membership suspended"
                : ws.tenantStatus === "SUSPENDED"
                ? "Workspace suspended"
                : ws.tenantStatus === "DELETING"
                ? "Workspace being deleted"
                : "Not available"
              : null;

            const isInvited = ws.membershipStatus === "INVITED";
            const isAccepting = acceptingId === ws.membershipId;

            return (
              <div key={ws.id} className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                <button
                  onClick={() => handlePick(ws)}
                  disabled={disabled}
                  className={`w-full p-4 text-left transition ${
                    disabled
                      ? "cursor-not-allowed opacity-60"
                      : "hover:border-teal-500 hover:bg-teal-50 dark:hover:border-teal-500 dark:hover:bg-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-900 dark:text-white">
                        {ws.name}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {ws.role} · {ws.planCode}
                      </p>
                    </div>
                    {reason && !isInvited && (
                      <span className="shrink-0 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        {reason}
                      </span>
                    )}
                  </div>
                </button>
                {isInvited && (
                  <div className="border-t border-slate-100 px-4 py-2.5 dark:border-slate-800">
                    <button
                      onClick={() => handleAcceptInvitation(ws)}
                      disabled={isAccepting || submitting}
                      className="w-full rounded-md bg-teal-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                    >
                      {isAccepting ? "Accepting…" : "Accept Invitation"}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <button
          onClick={handleCancel}
          disabled={submitting}
          className="mt-6 w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          Cancel and sign in again
        </button>
      </div>
    </div>
  );
}
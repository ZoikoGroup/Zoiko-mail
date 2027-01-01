"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  TOKENS_CHANGED_EVENT,
  clearTokens,
  getPlatformToken,
  isLoggedIn,
  setSignOutNotice,
} from "@/lib/auth-storage";
import { useMe, useLogout } from "@/lib/auth-hooks";
import { MEMBER_SIGN_IN_PATH } from "@/lib/member-sign-in";
import type { MeResponse } from "@/lib/auth-api";
import { workspaceDenialNotice } from "@/lib/workspace";
import { useSSE, useSSEStatus, type SSEEvent } from "@/lib/sse-client";
import { useToast } from "@/components/ui/Toast";

/** This hook is the member workspace; only sessions opened for it belong. */
const MEMBER_WORKSPACE = "MEMBER" as const;

// Roles that belong on the member dashboard. SUPPORT has its own dashboard
// at /support and should never land here.
const MEMBER_DASHBOARD_ROLES = ["OWNER", "ADMIN", "MEMBER"];

export type MemberShellStatus =
  | "loading"
  // SUPPORT holding a MEMBER-scoped session: render nothing, no explanation
  // screen. This mirrors the pre-extraction AppShell behaviour exactly —
  // SUPPORT gets a blank page, not AccessDenied.
  | "denied-silent"
  // Any other role that isn't OWNER/ADMIN/MEMBER (shouldn't normally reach
  // here, since the workspace guard effect below redirects first, but this
  // is the in-render fallback if it does).
  | "denied-role"
  | "ready";

/**
 * Every guard and real-time wiring both AppShell (the sidebar console) and
 * WebmailShell (the full-screen mail client) need. Previously duplicated
 * almost verbatim in AppShell; factored out here so the two layouts can't
 * drift apart on what counts as "this session may be here."
 *
 * Each shell still owns its own rendering (sidebar vs. top bar + rail,
 * loading spinner markup, etc.) — this hook only owns the guard decisions
 * and the toast/SSE plumbing feeding into whatever UI the shell renders.
 */
export function useMemberShell() {
  const router = useRouter();
  const { data, isLoading: meLoading, error: meError } = useMe();
  const me = data as MeResponse | undefined;
  const logout = useLogout();
  const qc = useQueryClient();
  const { toasts, add: addToast, dismiss } = useToast();

  // New mail arrives in bursts (a send to several of one's addresses, a
  // provider sync). One refetch and one toast per burst, and an event seen
  // before — a redelivery, or the same message announced twice — is ignored.
  const seenMail = useRef(new Set<string>());
  const pendingMail = useRef(0);
  const mailTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(mailTimer.current), []);

  // ── SSE real-time event handlers ──────────────────────────────────────────
  useSSE({
    NEW_MAIL: useCallback((e: SSEEvent) => {
      const id = e.payload?.messageId;
      if (id) {
        if (seenMail.current.has(id)) return;
        seenMail.current.add(id);
        if (seenMail.current.size > 500) seenMail.current.delete(seenMail.current.values().next().value!);
      }
      pendingMail.current += e.payload?.count ?? 1;
      clearTimeout(mailTimer.current);
      mailTimer.current = setTimeout(() => {
        const count = pendingMail.current;
        pendingMail.current = 0;
        // Lists, threads, unread counts — everything under "mail" that is on
        // screen refetches; the lists are replaced, never appended to, so a
        // message can't appear twice.
        void qc.invalidateQueries({ queryKey: ["mail"] });
        addToast({
          type: "mail",
          title: `${count} new email${count > 1 ? "s" : ""} arrived`,
          duration: 4000,
        });
      }, 250);
    }, [qc, addToast]),

    // A colleague read a message of ours: only where that shows is re-read.
    MAIL_READ: useCallback((e: SSEEvent) => {
      void qc.invalidateQueries({ queryKey: ["mail", "read-receipts", e.payload?.messageId] });
      void qc.invalidateQueries({ queryKey: ["mail", "list", "SENT"] });
    }, [qc]),

    AI_EXTRACTION_DONE: useCallback((e: SSEEvent) => {
      qc.invalidateQueries({ queryKey: ["ai", "actions"] });
      const count = e.payload?.actionCount ?? 0;
      if (count > 0) {
        addToast({
          type: "ai",
          title: `AI found ${count} action${count > 1 ? "s" : ""}`,
          body: "Go to AI drafting & summaries to review",
          duration: 5000,
        });
      }
    }, [qc, addToast]),

    AI_DRAFT_READY: useCallback(() => {
      qc.invalidateQueries({ queryKey: ["mail"] });
      addToast({
        type: "draft",
        title: "AI draft is ready",
        body: "Check your Drafts folder",
        duration: 5000,
      });
    }, [qc, addToast]),

    NOTIFICATION: useCallback((e: SSEEvent) => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
      // An invitation, an answer, a change or a cancellation: the calendar,
      // its invitation lists and badges refresh without a reload.
      if (e.payload?.kind === "calendar") qc.invalidateQueries({ queryKey: ["calendar"] });
      if (e.payload?.kind === "workgraph") qc.invalidateQueries({ queryKey: ["workgraph"] });
      if (e.payload?.kind === "task") qc.invalidateQueries({ queryKey: ["tasks"] });
      addToast({
        type: "notification",
        title: e.payload?.title ?? "New notification",
        body: e.payload?.body,
        duration: 4000,
      });
    }, [qc, addToast]),


    // Someone changed a task this person can see — theirs, one they gave
    // away, or their team's. Lists, counts and the open panel refresh.
    TASK_UPDATED: useCallback(() => {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["actions"] });
    }, [qc]),
  }, {
    // Whatever was announced while the stream was down was never received:
    // read the mailbox again rather than wait for the next message.
    onReconnect: () => {
      void qc.invalidateQueries({ queryKey: ["mail"] });
      void qc.invalidateQueries({ queryKey: ["ai", "actions"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
    },
  });

  // When the stream goes down, refetch once: that re-reads the mailbox and
  // moves the mail queries onto their faster fallback polling straight away
  // (React Query only re-reads refetchInterval after a fetch).
  const sseStatus = useSSEStatus();
  useEffect(() => {
    if (sseStatus === "down") void qc.invalidateQueries({ queryKey: ["mail"] });
  }, [sseStatus, qc]);

  // Auth guard for every page that uses either shell: on mount, and again
  // whenever this tab's tokens change. The api client clears them when the
  // server ends the session (revoked, or Member access removed by an admin:
  // 403 WORKSPACE_ACCESS_NOT_ASSIGNED) and stores the reason to show on the
  // sign-in page; checking only on mount left the shell on its loader.
  useEffect(() => {
    const check = () => {
      if (!isLoggedIn()) router.replace(MEMBER_SIGN_IN_PATH);
    };
    check();
    window.addEventListener(TOKENS_CHANGED_EVENT, check);
    return () => window.removeEventListener(TOKENS_CHANGED_EVENT, check);
  }, [router]);

  // The identity could not be established at all: nothing to render from.
  // The api client has already stored any explanation it had.
  useEffect(() => {
    if (meError && !getPlatformToken()) router.replace(MEMBER_SIGN_IN_PATH);
  }, [meError, router]);

  // Staff-token guard: a user with a platform token (staff) has no tenant
  // membership, so useMe() will never resolve here and the loading gate
  // would hang forever. Send them to /support where their token is valid.
  useEffect(() => {
    if (getPlatformToken()) {
      router.replace("/support");
    }
  }, [router]);

  // Workspace guard: this is the member workspace, so only a session opened
  // for it belongs here. A session that belongs elsewhere is ended rather
  // than quietly redirected, because switching workspace requires signing
  // in again.
  useEffect(() => {
    if (getPlatformToken() || meLoading || !me) return;
    const scope = me.workspace;
    if (scope === MEMBER_WORKSPACE) return;

    setSignOutNotice(workspaceDenialNotice(MEMBER_WORKSPACE, scope));
    clearTokens();
    router.replace(MEMBER_SIGN_IN_PATH);
  }, [me, meLoading, router]);

  let status: MemberShellStatus = "loading";
  if (!meLoading && me && me.workspace === MEMBER_WORKSPACE) {
    if (me.membership.role === "SUPPORT") {
      status = "denied-silent";
    } else if (!MEMBER_DASHBOARD_ROLES.includes(me.membership.role)) {
      status = "denied-role";
    } else {
      status = "ready";
    }
  }

  return { me, meLoading, status, logout, toasts, dismissToast: dismiss };
}

export function initials(name?: string, email?: string) {
  const base = (name?.trim() || email || "?").trim();
  const parts = base.split(/\s+/);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : base.slice(0, 2)).toUpperCase();
}
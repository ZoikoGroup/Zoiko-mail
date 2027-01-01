"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "./api-client";
import { getSSEStatus } from "./sse-client";
import {
  listMail,
  getMessage,
  getReadReceipts,
  listLabels,
  createLabel,
  deleteLabel,
  assignLabel,
  removeLabel,
  updateMailItem,
  bulkMailAction,
  permanentlyDeleteMessage,
  emptyTrash,
  createDraft,
  sendDraft,
  scheduleDraft,
  cancelSchedule,
  deleteDraft,
  reply as replyApi,
  replyAll as replyAllApi,
  forward as forwardApi,
  fetchUnreadCounts,
  uploadAttachment,
  listSendableMailboxes,
  type SendableMailbox,
  type ListMailParams,
  type ListMailResponse,
  type MailItem,
  type BulkAction,
  type Recipients,
  listThreads,
  getThread,
  type ListThreadsParams,
  getSignature,
  updateSignature,
  getMyMailbox,
  snoozeMessage,
  listSharedInboxes,
  suggestRecipients,
} from "./mail-api";

/**
 * How often the mailbox is re-read without being told to.
 *
 * The live stream (useMemberShell → NEW_MAIL) is what makes new mail appear;
 * this is the net under it. While the stream is down the mailbox is polled so
 * mail still arrives within seconds, and while it is up a slow re-read covers
 * an event that was lost on the way. Hidden tabs don't poll (React Query's
 * default), and catch up when they are shown again.
 */
export const mailRefetchInterval = () => (getSSEStatus() === "open" ? 120_000 : 15_000);

// Every parameter that changes the result is in the key. It used to leave out
// the search text and the from/to/date/attachment filters, so a search could
// be answered from the cache of the unfiltered list; and a shared inbox
// (mailboxId) must never share a cache entry with one's own.
const listKey = (params: ListMailParams) =>
  [
    "mail", "list", params.folder ?? "INBOX", params.starredOnly ?? false, params.unreadOnly ?? false,
    params.labelId ?? null, params.page ?? 1, params.mailboxId ?? null, params.q ?? "", params.from ?? "",
    params.to ?? "", params.hasAttachment ?? false, params.dateAfter ?? "", params.dateBefore ?? "",
    params.limit ?? 25,
  ] as const;

export function useMailList(params: ListMailParams) {
  return useQuery({
    queryKey: listKey(params),
    queryFn: () => listMail(params),
    staleTime: 15_000,
    // SSE pushes NEW_MAIL events to invalidate this cache; polling is only
    // the fallback (mailRefetchInterval). refetchOnWindowFocus stays on.
    refetchInterval: mailRefetchInterval,
  });
}

export function useUnreadCounts() {
  return useQuery({
    queryKey: ["mail", "unread-counts"],
    queryFn: fetchUnreadCounts,
    staleTime: 15_000,
    // NEW_MAIL invalidates this; polling is only the fallback.
    refetchInterval: mailRefetchInterval,
  });
}

export function useMessage(messageId: string | null, mailboxId?: string | null) {
  return useQuery({
    queryKey: ["mail", "message", messageId, mailboxId ?? null],
    queryFn: () => getMessage(messageId as string, mailboxId ?? undefined),
    enabled: Boolean(messageId),
    staleTime: 15_000,
  });
}

/** Who has read a message of one's own; MAIL_READ (useMemberShell) refreshes it. */
export function useReadReceipts(messageId: string | null) {
  return useQuery({
    queryKey: ["mail", "read-receipts", messageId],
    queryFn: () => getReadReceipts(messageId as string),
    enabled: Boolean(messageId),
    staleTime: 15_000,
    refetchInterval: mailRefetchInterval,
  });
}

export function useMailLabels() {
  return useQuery({ queryKey: ["mail", "labels"], queryFn: listLabels, staleTime: 60_000 });
}

export function useCreateLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; color: string }) => createLabel(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail", "labels"] }),
  });
}

export function useDeleteLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (labelId: string) => deleteLabel(labelId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail", "labels"] });
      qc.invalidateQueries({ queryKey: ["mail", "list"] });
    },
  });
}

export function useAssignLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; labelId: string }) => assignLabel(v.messageId, v.labelId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail", "list"] });
      qc.invalidateQueries({ queryKey: ["mail", "message"] });
    },
  });
}

export function useRemoveLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; labelId: string }) => removeLabel(v.messageId, v.labelId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail", "list"] });
      qc.invalidateQueries({ queryKey: ["mail", "message"] });
    },
  });
}

// Triage a single item (read / star / move). Optimistically patches every
// cached list page so the UI reacts instantly, then refetches to reconcile.
export function useUpdateMailItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      messageId: string;
      isRead?: boolean;
      isStarred?: boolean;
      folder?: "INBOX" | "ARCHIVE" | "TRASH" | "SPAM";
      /** A shared inbox the message is in; omitted for one's own mailbox. */
      mailboxId?: string;
    }) => updateMailItem(v.messageId, { isRead: v.isRead, isStarred: v.isStarred, folder: v.folder }, v.mailboxId),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ["mail", "list"] });
      const snapshots = qc.getQueriesData<ListMailResponse>({ queryKey: ["mail", "list"] });
      snapshots.forEach(([key, data]) => {
        if (!data) return;
        qc.setQueryData<ListMailResponse>(key, {
          ...data,
          items: data.items.map((it) =>
            it.messageId === v.messageId
              ? {
                ...it,
                isRead: v.isRead ?? it.isRead,
                isStarred: v.isStarred ?? it.isStarred,
              }
              : it
          ),
        });
      });
      return { snapshots };
    },
    onError: (_e, _v, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["mail", "list"] });
      // Reading or moving a message changes the rail's unread badges too.
      void qc.invalidateQueries({ queryKey: ["mail", "unread-counts"] });
      void qc.invalidateQueries({ queryKey: ["mail", "shared-inboxes"] });
    },
  });
}

/**
 * The shared and delegated mailboxes this person can read, with unread
 * counts, for the rail's "Shared inboxes" section. Under ["mail"], so the
 * live NEW_MAIL refresh and the fallback polling cover it like the rest.
 */
export function useSharedInboxes() {
  return useQuery({
    queryKey: ["mail", "shared-inboxes"],
    queryFn: listSharedInboxes,
    staleTime: 15_000,
    refetchInterval: mailRefetchInterval,
  });
}

/** The caller's own mailbox: address + storage used/limit, for the folder
 * rail's storage meter and the account menu. */
export function useMyMailbox() {
  return useQuery({
    queryKey: ["mail", "mailbox"],
    queryFn: getMyMailbox,
    staleTime: 30_000,
  });
}

/**
 * To/Cc/Bcc autocomplete from the person's own mail. Under the "mail" key,
 * so sending a message — which invalidates "mail" — makes the address just
 * written to suggestible straight away. The previous answer stays on screen
 * while the next one loads, so the list does not flicker on each keystroke.
 */
/**
 * Suggestions for what is typed in To, Cc or Bcc. `isPlaceholderData` is true
 * while the list shown is the answer for an earlier, shorter prefix.
 */
export function useRecipientSuggestions(q: string) {
  const term = q.trim().toLowerCase();
  return useQuery({
    queryKey: ["mail", "recipient-suggestions", term],
    queryFn: () => suggestRecipients(term),
    enabled: term.length >= 1,
    staleTime: 30_000,
    placeholderData: (previous, previousQuery) =>
      // Keep the last list only while the person is narrowing the same word;
      // a list for "jo" is still a fair guess for "joh", not for "ma".
      previousQuery && term.startsWith(String(previousQuery.queryKey[2] ?? "")) ? previous : undefined,
  });
}

export function useSnoozeMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; until: string | null }) =>
      snoozeMessage(v.messageId, v.until),
    // Snoozing moves a message between the INBOX and SNOOZED views (and
    // changes the rail's badge counts), so invalidate both rather than
    // trying to patch two separate query-cache entries optimistically.
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail", "list"] });
      qc.invalidateQueries({ queryKey: ["mail", "unread-counts"] });
    },
  });
}

export function useBulkMailAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageIds: string[]; action: BulkAction }) =>
      bulkMailAction(v.messageIds, v.action),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail", "list"] }),
  });
}

export function usePermanentlyDelete() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => permanentlyDeleteMessage(messageId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
}

export function useEmptyTrash() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: emptyTrash,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
}

export function useDeleteDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => deleteDraft(messageId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
}

/**
 * Actions on a message waiting in the send queue.
 *
 * The API only edits, sends or schedules a DRAFT, so each of these takes the
 * message off the queue first: reschedule is cancel + schedule, send now is
 * cancel + send, and cancel alone leaves it in Drafts.
 */
export function useScheduledMessageAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { messageId: string; action: "cancel" | "sendNow" | "reschedule"; scheduledAt?: string }) => {
      await cancelSchedule(v.messageId);
      if (v.action === "sendNow") await sendDraft(v.messageId);
      if (v.action === "reschedule") await scheduleDraft(v.messageId, v.scheduledAt as string);
    },
    // Whatever happened, the message left (or moved within) the queue.
    onSettled: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
}

// export type ComposerMode = "new" | "reply" | "replyAll" | "forward";
export type ComposerMode = "new" | "reply" | "replyAll" | "forward" | "edit";

export interface ComposerPayload {
  mode: ComposerMode;
  sourceId?: string; // required for reply/replyAll/forward
  subject?: string; // new only (reply/forward subject is derived server-side)
  recipients?: Recipients; // new + forward
  textBody: string;
  /** Rich-text body from the compose editor. textBody stays the plain-text
   * fallback (mail clients that can't render HTML, search indexing, etc.) —
   * the backend already accepts both on every one of these endpoints. */
  htmlBody?: string;
  action: "send" | "draft" | "schedule";
  scheduledAt?: string; // ISO, required when action === "schedule"
  files?: File[]; // attachments to upload after draft creation
  /** Compose as a shared mailbox; omitted means the caller's own address. */
  sendAsMailboxId?: string;
  /** Reply/forward: the body already carries the quoted original. */
  includesQuote?: boolean;
}

/**
 * The From options for the composer.
 *
 * Long staleTime: an assignment changing mid-composition is rare, and the
 * server re-checks send permission on both the draft and the send, so a stale
 * list cannot turn into an unauthorised send — only into a refusal.
 */
export function useSendableMailboxes() {
  return useQuery<{ mailboxes: SendableMailbox[] }>({
    queryKey: ["mail", "send-as"],
    queryFn: listSendableMailboxes,
    staleTime: 5 * 60 * 1000,
  });
}

export interface ComposerResult {
  draftId: string;
  action: "sent" | "draft" | "scheduled";
  gated: boolean; // true when a send was requested but blocked by policy/mailbox
  gateMessage?: string;
}

// Orchestrates the backend's create-then-send model. Because reply/forward and
// createDraft persist a draft *before* sending, a blocked send (Track B gate:
// 403 policy / 429 suspended or warm-up) degrades gracefully to "saved as
// draft" rather than losing the user's message.
export function useComposerSubmit() {
  const qc = useQueryClient();
  return useMutation<ComposerResult, Error, ComposerPayload>({
    mutationFn: async (p) => {
      // 1) create the draft according to mode
      let draft: MailItem;
      if (p.mode === "new") {
        draft = await createDraft({
          subject: p.subject ?? "",
          textBody: p.textBody,
          htmlBody: p.htmlBody,
          recipients: p.recipients ?? { to: [], cc: [], bcc: [] },
          sendAsMailboxId: p.sendAsMailboxId,
        });
      } else if (p.mode === "reply") {
        draft = await replyApi(p.sourceId as string, {
          textBody: p.textBody,
          htmlBody: p.htmlBody,
          sendAsMailboxId: p.sendAsMailboxId,
          includesQuote: p.includesQuote,
        });
      } else if (p.mode === "replyAll") {
        draft = await replyAllApi(p.sourceId as string, {
          textBody: p.textBody,
          htmlBody: p.htmlBody,
          sendAsMailboxId: p.sendAsMailboxId,
          includesQuote: p.includesQuote,
        });
      } else {
        draft = await forwardApi(p.sourceId as string, {
          recipients: p.recipients as Recipients,
          textBody: p.textBody,
          htmlBody: p.htmlBody,
          sendAsMailboxId: p.sendAsMailboxId,
          includesQuote: p.includesQuote,
        });
      }

      const draftId = draft.messageId ?? draft.id;

      // 1.5) upload attachments if any
      if (p.files && p.files.length > 0) {
        for (const file of p.files) {
          await uploadAttachment(draftId, file);
        }
      }

      // 2) act on it
      if (p.action === "draft") {
        return { draftId, action: "draft", gated: false };
      }
      if (p.action === "schedule") {
        await scheduleDraft(draftId, p.scheduledAt as string);
        return { draftId, action: "scheduled", gated: false };
      }
      // action === "send" — catch the runtime Track B gate specifically
      try {
        await sendDraft(draftId);
        return { draftId, action: "sent", gated: false };
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
          return {
            draftId,
            action: "draft",
            gated: true,
            gateMessage:
              err.status === 429
                ? "Your mailbox can't send right now (suspended or warming up). Saved as a draft."
                : "Sending isn't enabled for your mailbox yet. Saved as a draft.",
          };
        }
        throw err; // genuine failure
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail", "list"] }),
  });
}

export type { MailItem };

// ---- Threads --------------------------------------------------------------
// staleTime: 15s matches useMailList — threads change at the same cadence
// as mail (new incoming messages create/update threads).

const threadsListKey = (params: ListThreadsParams) =>
  ["mail", "threads", "list", params.page ?? 1, params.limit ?? 25, params.q ?? ""] as const;

export function useThreads(params: ListThreadsParams) {
  return useQuery({
    queryKey: threadsListKey(params),
    queryFn: () => listThreads(params),
    staleTime: 15_000,
    refetchInterval: mailRefetchInterval,
  });
}

export function useThread(threadId: string | null) {
  return useQuery({
    queryKey: ["mail", "threads", "detail", threadId],
    queryFn: () => getThread(threadId as string),
    enabled: Boolean(threadId),
    staleTime: 15_000,
  });
}

export function useSignature() {
  return useQuery({
    queryKey: ["mail", "signature"],
    queryFn: getSignature,
    staleTime: 5 * 60 * 1000, // 5 min — signature doesn't change often
  });
}
 
export function useUpdateSignature() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (signature: string | null) => updateSignature(signature),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail", "signature"] }),
  });
}
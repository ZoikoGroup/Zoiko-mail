import { apiRequest, ApiError, newIdempotencyKey, refreshAccessToken } from "./api-client";
import { API_BASE } from "./config";
import { getAccessToken } from "./auth-storage";

// ---- Types (mirror the backend mail module) --------------------------------
export type MailFolder = "INBOX" | "SENT" | "DRAFTS" | "ARCHIVE" | "TRASH" | "QUARANTINE" | "SPAM";
/**
 * What the folder rail and the list query can ask for. SNOOZED, SCHEDULED
 * and STARRED are never a message's actual stored folder (see mail.service.ts
 * on the backend) — they're view filters the backend resolves into a where
 * clause. A message's own `folder` field (MailItemBase below) is always a
 * real MailFolder; only the request/response around "which view is this"
 * uses the wider type.
 */
export type MailListFolder = MailFolder | "SNOOZED" | "SCHEDULED" | "STARRED";
export type RecipientType = "TO" | "CC" | "BCC";
export type MessageStatus =
  | "DRAFT" | "QUEUED" | "SCHEDULED" | "SENT" | "FAILED" | "RECEIVED" | string;

export interface MailRecipient {
  id: string;
  email: string;
  type: RecipientType;
  deliveryStatus: string;
}

export interface MailAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  /**
   * BLOCKED: the file arrived carrying something that could harm the
   * reader's computer (a program, or a ZIP that hides one or would fill the
   * disk). It is kept as evidence but can't be opened or downloaded.
   */
  scanStatus?: "PENDING" | "CLEAN" | "BLOCKED" | "ERROR";
  /** Which check stopped it, when it was blocked. */
  threatCategory?: string | null;
}

export interface MailLabel {
  id: string;
  name: string;
  color: string;
}

export interface EmailMessage {
  id: string;
  subject: string;
  textBody: string | null;
  htmlBody: string | null;
  status: MessageStatus;
  sentAt: string | null;
  scheduledAt: string | null;
  threadId: string | null;
  authorUserId: string;
  fromAddress: string | null;
  fromName: string | null;
  createdAt: string;
  sourceAiActionId?: string | null;
  recipients: MailRecipient[];
  attachments: MailAttachment[];
  author: { id: string; email: string; displayName: string };
}

/**
 * A message as a list endpoint returns it: metadata, a snippet, and a count
 * of attachments — no body.
 *
 * List responses carry this and detail responses carry `EmailMessage`, which
 * is why they are separate types rather than one with optional fields. The
 * API stopped shipping bodies in lists (API §9 / AC-011), and an optional
 * `textBody` would let a screen read one and silently render nothing.
 */
export interface EmailMessageSummary {
  id: string;
  subject: string;
  snippet: string | null;
  status: MessageStatus;
  sentAt: string | null;
  scheduledAt: string | null;
  threadId: string | null;
  authorUserId: string;
  fromAddress: string | null;
  fromName: string | null;
  createdAt: string;
  updatedAt: string;
  recipients: MailRecipient[];
  hasAttachments: boolean;
  attachmentCount: number;
  author: { id: string; email: string; displayName: string };
  /**
   * The AI action that produced this draft, when one did.
   *
   * On the summary as well as the detail because that is where it is used:
   * the draft-generation poll lists DRAFTS and looks for the message its
   * action produced. An id is metadata, so carrying it here is consistent
   * with AC-011 — what the list must not carry is the body.
   */
  sourceAiActionId?: string | null;
}

interface MailItemBase {
  id: string;
  messageId: string;
  folder: MailFolder;
  isRead: boolean;
  isStarred: boolean;
  createdAt: string;
  updatedAt: string;
  labels: MailLabel[];
}

/** A row in a folder listing. */
export interface MailListItem extends MailItemBase {
  message: EmailMessageSummary;
  /** Sent only: how many colleagues have read it. Null while receipts are off. */
  readReceipt?: ReadReceiptSummary | null;
}

export interface ReadReceiptSummary {
  colleagues: number;
  read: number;
  lastReadAt: string | null;
}

/** Which colleagues have read a message of one's own. */
export interface ReadReceiptList {
  enabled: boolean;
  /** `readAt` null: no read recorded, which is not the same as unread. */
  readers: { name: string | null; email: string; readAt: string | null }[];
}

/** A single message read by id, and what the mutations return. */
export interface MailItem extends MailItemBase {
  message: EmailMessage;
}

export interface MailPagination {
  folder: MailListFolder;
  starredOnly: boolean;
  labelId?: string;
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListMailResponse {
  items: MailListItem[];
  pagination: MailPagination;
}

export interface ListMailParams {
  folder?: MailListFolder;
  starredOnly?: boolean;
  unreadOnly?: boolean;
  labelId?: string;
  q?: string;
  from?: string;
  to?: string;
  hasAttachment?: boolean;
  dateAfter?: string;
  dateBefore?: string;
  page?: number;
  limit?: number;
  /** A shared or delegated mailbox to read instead of one's own. */
  mailboxId?: string;
}

export interface Recipients {
  to: string[];
  cc?: string[];
  bcc?: string[];
}

export interface CreateDraftInput {
  subject: string;
  textBody?: string | null;
  htmlBody?: string | null;
  recipients: Recipients;
  /** Send as a shared mailbox instead of one's own address (Security §10). */
  sendAsMailboxId?: string;
}

/** An address the caller may compose from. */
export interface SendableMailbox {
  id: string;
  address: string;
  type: "USER" | "SHARED" | "DISTRIBUTION" | "SYSTEM" | "NO_REPLY";
  shared: boolean;
  /** Listed but unusable: sending from this mailbox is currently suspended. */
  sendSuspended: boolean;
}

export type BulkAction =
  | "MARK_READ" | "MARK_UNREAD" | "STAR" | "UNSTAR" | "ARCHIVE" | "TRASH" | "RESTORE"
  | "SPAM" | "NOT_SPAM";

// ---- Read ------------------------------------------------------------------
export async function listMail(params: ListMailParams = {}): Promise<ListMailResponse> {
  const q = new URLSearchParams();
  q.set("folder", params.folder ?? "INBOX");
  if (params.starredOnly) q.set("starredOnly", "true");
  if (params.unreadOnly) q.set("unreadOnly", "true");
  if (params.labelId) q.set("labelId", params.labelId);
  if (params.q) q.set("q", params.q);
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  if (params.hasAttachment) q.set("hasAttachment", "true");
  if (params.dateAfter) q.set("dateAfter", params.dateAfter);
  if (params.dateBefore) q.set("dateBefore", params.dateBefore);
  if (params.mailboxId) q.set("mailboxId", params.mailboxId);
  q.set("page", String(params.page ?? 1));
  q.set("limit", String(params.limit ?? 25));
  return apiRequest<ListMailResponse>(`/mail?${q.toString()}`);
}

export async function fetchUnreadCounts(): Promise<Record<string, number>> {
  const data = await apiRequest<{ counts: Record<string, number> }>("/mail/unread-counts");
  return data.counts ?? {};
}

export async function getMessage(messageId: string, mailboxId?: string): Promise<MailItem> {
  return apiRequest<MailItem>(`/mail/${messageId}${mailboxId ? `?mailboxId=${mailboxId}` : ""}`);
}

export async function getReadReceipts(messageId: string): Promise<ReadReceiptList> {
  return apiRequest<ReadReceiptList>(`/mail/${messageId}/read-receipts`);
}

/** A mailbox besides one's own that this person can read. */
export interface SharedInbox {
  id: string;
  address: string;
  type: "USER" | "SHARED" | "DISTRIBUTION" | "SYSTEM" | "NO_REPLY";
  /** A colleague's personal mailbox delegated to this person. */
  delegated: boolean;
  canSend: boolean;
  canManage: boolean;
  unread: number;
}

export async function listSharedInboxes(): Promise<SharedInbox[]> {
  const data = await apiRequest<{ mailboxes: SharedInbox[] }>("/mail/shared-inboxes");
  return data.mailboxes ?? [];
}

export async function listLabels(): Promise<MailLabel[]> {
  const data = await apiRequest<{ labels: MailLabel[] }>("/mail/labels");
  return data.labels ?? [];
}

export async function createLabel(input: { name: string; color: string }): Promise<MailLabel> {
  return apiRequest<MailLabel>("/mail/labels", { method: "POST", body: input });
}

export async function deleteLabel(labelId: string): Promise<void> {
  await apiRequest(`/mail/labels/${labelId}`, { method: "DELETE" });
}

export async function assignLabel(messageId: string, labelId: string): Promise<void> {
  await apiRequest(`/mail/${messageId}/labels/${labelId}`, { method: "PUT" });
}

export async function removeLabel(messageId: string, labelId: string): Promise<void> {
  await apiRequest(`/mail/${messageId}/labels/${labelId}`, { method: "DELETE" });
}

// ---- Triage ----------------------------------------------------------------
export async function updateMailItem(
  messageId: string,
  input: { isRead?: boolean; isStarred?: boolean; folder?: "INBOX" | "ARCHIVE" | "TRASH" | "SPAM" },
  mailboxId?: string
): Promise<MailItem> {
  return apiRequest<MailItem>(`/mail/${messageId}${mailboxId ? `?mailboxId=${mailboxId}` : ""}`, { method: "PATCH", body: input });
}

export async function bulkMailAction(messageIds: string[], action: BulkAction) {
  return apiRequest(`/mail/bulk`, { method: "PATCH", body: { messageIds, action } });
}

// Permanent deletion (trash items only server-side) and empty-trash.
export async function permanentlyDeleteMessage(messageId: string): Promise<void> {
  await apiRequest(`/mail/${messageId}`, { method: "DELETE" });
}

export async function emptyTrash(): Promise<{ deletedCount: number }> {
  return apiRequest<{ deletedCount: number }>("/mail/trash", { method: "DELETE" });
}

// ---- Compose / send (Track B — gated at runtime by policy/mailbox status) --
export async function createDraft(input: CreateDraftInput): Promise<MailItem> {
  return apiRequest<MailItem>("/mail/drafts", { method: "POST", body: input });
}

export async function updateDraft(
  messageId: string,
  input: Partial<CreateDraftInput>
): Promise<MailItem> {
  return apiRequest<MailItem>(`/mail/drafts/${messageId}`, { method: "PATCH", body: input });
}

export async function deleteDraft(messageId: string) {
  return apiRequest(`/mail/drafts/${messageId}`, { method: "DELETE" });
}

/**
 * Sends a draft. Pass the same `idempotencyKey` when retrying a send whose
 * outcome is unknown: if the first one went through, the server replays its
 * answer rather than sending the message twice.
 */
export async function sendDraft(messageId: string, idempotencyKey?: string) {
  return apiRequest(`/mail/drafts/${messageId}/send`, {
    method: "POST",
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  });
}

export async function scheduleDraft(messageId: string, scheduledAt: string, idempotencyKey?: string) {
  return apiRequest(`/mail/drafts/${messageId}/schedule`, {
    method: "POST",
    body: { scheduledAt },
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  });
}

/** Takes a scheduled message off the send queue; it becomes a draft again. */
export async function cancelSchedule(messageId: string) {
  return apiRequest(`/mail/drafts/${messageId}/schedule`, { method: "DELETE" });
}

/**
 * Addresses the caller may send from.
 *
 * Their own mailbox plus any shared mailbox they hold send on — the server
 * decides that, so a mailbox they can only read never reaches the picker.
 */
export async function listSendableMailboxes(): Promise<{ mailboxes: SendableMailbox[] }> {
  return apiRequest<{ mailboxes: SendableMailbox[] }>("/mail/send-as");
}

export async function reply(
  messageId: string,
  body: { textBody?: string; htmlBody?: string; sendAsMailboxId?: string; includesQuote?: boolean }
) {
  return apiRequest<MailItem>(`/mail/${messageId}/reply`, { method: "POST", body });
}

export async function replyAll(
  messageId: string,
  body: { textBody?: string; htmlBody?: string; sendAsMailboxId?: string; includesQuote?: boolean }
) {
  return apiRequest<MailItem>(`/mail/${messageId}/reply-all`, { method: "POST", body });
}

export async function forward(
  messageId: string,
  body: {
    recipients: Recipients;
    textBody?: string;
    htmlBody?: string;
    sendAsMailboxId?: string;
    includesQuote?: boolean;
  }
) {
  return apiRequest<MailItem>(`/mail/${messageId}/forward`, { method: "POST", body });
}

// ---- Attachments -----------------------------------------------------------
// The download endpoint returns binary with an auth header, so we fetch it as a
// blob and trigger a browser download rather than using a plain <a href>.
/** Where an attachment is fetched from; a shared inbox's need its mailbox. */
export function attachmentUrl(messageId: string, attachmentId: string, mailboxId?: string | null): string {
  return `${API_BASE}/mail/${messageId}/attachments/${attachmentId}${mailboxId ? `?mailboxId=${mailboxId}` : ""}`;
}

export async function downloadAttachment(
  messageId: string,
  attachment: MailAttachment,
  mailboxId?: string | null
): Promise<void> {
  const token = getAccessToken();
  const res = await fetch(attachmentUrl(messageId, attachment.id, mailboxId), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    // Code and details kept, so a caller can tell a file blocked as harmful
    // (ATTACHMENT_BLOCKED, with the check that stopped it) from a refusal of
    // access (FORBIDDEN), which says nothing about the file.
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error?.message || "Couldn't download attachment", body?.error?.code, body?.error?.details);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Not in the same tick as the click: some browsers cancel a download whose
  // URL is revoked before they have started reading it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Puts one file on a draft.
 *
 * A raw fetch, because the body is multipart rather than JSON — which is why
 * it once went out without the Idempotency-Key every mail write needs, and
 * every upload was refused ("This operation requires an Idempotency-Key
 * header"). The key is the caller's, one per file: retrying the same file
 * with it returns the attachment already stored instead of a second copy.
 * An expired session is renewed once and the same request replayed.
 */
export async function uploadAttachment(
  messageId: string,
  file: File,
  idempotencyKey: string = newIdempotencyKey()
): Promise<MailAttachment> {
  const attempt = async () => {
    const token = getAccessToken();
    const form = new FormData();
    form.append("file", file, file.name);
    try {
      return await fetch(`${API_BASE}/mail/drafts/${messageId}/attachments`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Idempotency-Key": idempotencyKey,
        },
        body: form,
      });
    } catch {
      throw new ApiError(0, `Couldn't upload ${file.name}: the connection dropped. Try again.`, "NETWORK_ERROR");
    }
  };
  let res = await attempt();
  if (res.status === 401 && (await refreshAccessToken())) res = await attempt();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const reason = body.error?.message || `Upload failed (${res.status})`;
    throw new ApiError(res.status, `Couldn't attach ${file.name}: ${reason}`, body.error?.code, body.error?.details);
  }
  const json = await res.json();
  return json.data;
}

export async function deleteAttachment(
  messageId: string,
  attachmentId: string
): Promise<void> {
  await apiRequest(`/mail/drafts/${messageId}/attachments/${attachmentId}`, {
    method: "DELETE",
  });
}

// ---- Threads --------------------------------------------------------------
// The backend groups related messages into threads (subject + participants).
// The list view returns one thread per row with only the most recent message
// preview inside; the detail view returns the full message list chronologically.

interface MessageThreadBase {
  id: string;
  subjectNormalized: string;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
}

/**
 * A thread in a list response: the most recent message only (the backend does
 * `take: 1`), and as a summary rather than a full message.
 *
 * The list screen shows a preview, which is what `snippet` is for. It used to
 * receive the whole body and cut 140 characters out of it in the browser.
 */
export interface ThreadSummary extends MessageThreadBase {
  messages: EmailMessageSummary[];
}

/** A thread read by id: every message it holds, in chronological order. */
export interface MessageThread extends MessageThreadBase {
  messages: EmailMessage[];
}

export interface ThreadPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListThreadsResponse {
  threads: ThreadSummary[];
  pagination: ThreadPagination;
}

export interface ListThreadsParams {
  page?: number;
  limit?: number;
  q?: string;
}

export async function listThreads(params: ListThreadsParams = {}): Promise<ListThreadsResponse> {
  const q = new URLSearchParams();
  q.set("page", String(params.page ?? 1));
  q.set("limit", String(params.limit ?? 25));
  if (params.q) q.set("q", params.q);
  return apiRequest<ListThreadsResponse>(`/threads?${q.toString()}`);
}

export async function getThread(threadId: string): Promise<MessageThread> {
  return apiRequest<MessageThread>(`/threads/${threadId}`);
}

// ---- Signature --------------------------------------------------------------
 
export async function getSignature(): Promise<{ signature: string | null }> {
  return apiRequest<{ signature: string | null }>("/mail/signature");
}
 
export async function updateSignature(signature: string | null): Promise<{ signature: string | null }> {
  return apiRequest<{ signature: string | null }>("/mail/signature", {
    method: "PATCH",
    body: { signature },
  });
}

export interface MyMailbox {
  address: string;
  storageUsed: number;
  storageLimit: number;
  /** The workspace shows senders when colleagues read their messages. */
  readReceipts?: boolean;
}

/** The caller's own mailbox — account menu and the folder rail's storage meter. */
export async function getMyMailbox(): Promise<MyMailbox> {
  return apiRequest<MyMailbox>("/mail/mailbox");
}

/** One address the composer can suggest, from the signed-in person's own mail. */
export interface RecipientSuggestion {
  email: string;
  name: string | null;
  /** Messages in the person's history that involve this address. */
  timesSeen: number;
  /** Of those, messages the person wrote to it. */
  timesWritten: number;
  lastSeenAt: string;
}

/**
 * To/Cc/Bcc autocomplete. Only addresses from the caller's own sent and
 * received mail in this workspace — an account with no mail gets none. Asks
 * for up to 20 (the server's maximum), so that after the composer leaves out
 * the people already on the message there are still enough to show.
 */
export async function suggestRecipients(q: string, limit = 20): Promise<RecipientSuggestion[]> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return apiRequest<RecipientSuggestion[]>(`/mail/recipient-suggestions?${params.toString()}`);
}

/** Pass `until: null` to unsnooze. */
export async function snoozeMessage(
  messageId: string,
  until: string | null
): Promise<{ messageId: string; snoozedUntil: string | null }> {
  return apiRequest(`/mail/${messageId}/snooze`, {
    method: "PATCH",
    body: { until },
  });
}
import { Prisma, type DeliveryEventType, type MailFolder, type MembershipRole, type MessageStatus, type RecipientType } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { withCrossTenant } from "../../config/tenantScope.js";
import { env } from "../../config/env.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { auditService } from "../audit/audit.service.js";
import { billingService } from "../billing/billing.service.js";
import { policyService } from "../policy/policy.service.js";
import { attachmentStorage } from "./attachment.storage.js";
import { inspectAttachment, opensAsZip } from "./attachment-inspection.js";
import { storageService } from "./storage.service.js";
import {
  messageListSelect,
  normalizeSubject,
  toListMessage,
  uniqueParticipants,
} from "../message/message.utils.js";
import { deliveryProtectionService } from "../delivery-protection/delivery-protection.service.js";
import { sharedMailboxService } from "./shared-mailbox.service.js";
import { readReceiptsService } from "./read-receipts.service.js";
import { participantService } from "../participant/participant.service.js";
import { jobService } from "../job/job.service.js";
import { sseManager } from "../../common/sse/sse.manager.js";
import { outboundAvailable } from "../mail-transport/outbound.js";
import { membershipService } from "../membership/membership.service.js";
import { mailboxCleanupService } from "./mailbox-cleanup.service.js";
import { resolveWorkspaces } from "./mailbox-access.service.js";
import { reachableWorkspaces } from "../../common/utils/workspaceScope.js";
import type { BulkMailboxActionInput, CreateDraftInput, CreateLabelInput, ListMailInput, UpdateDraftInput, UpdateLabelInput, UpdateMailboxItemInput } from "./mail.schema.js";

/**
 * Why a member cannot be given a personal mailbox, or null when they can.
 *
 * One rule for the candidate list and for creation alike. Pending invitees
 * are eligible: the mailbox waits for them, exactly as when one is created
 * together with the invitation. Support seats are not members of the
 * workspace's mail, and a suspended or disabled account cannot use one.
 */
export type MailboxIneligibility =
  | "NOT_A_MEMBER"
  | "MEMBERSHIP_SUSPENDED"
  | "SUPPORT_SEAT"
  | "ACCOUNT_DISABLED"
  | "HAS_MAILBOX";

export function mailboxIneligibility(member: {
  status: string;
  role: string;
  user: { status: string };
  mailbox: unknown;
}): MailboxIneligibility | null {
  if (member.status !== "ACTIVE" && member.status !== "INVITED") {
    return member.status === "SUSPENDED" ? "MEMBERSHIP_SUSPENDED" : "NOT_A_MEMBER";
  }
  if (member.role === "SUPPORT") return "SUPPORT_SEAT";
  if (member.user.status === "SUSPENDED" || member.user.status === "DISABLED") return "ACCOUNT_DISABLED";
  if (member.mailbox) return "HAS_MAILBOX";
  return null;
}

function ineligibleError(reason: MailboxIneligibility, email?: string, mailboxAddress?: string): AppError {
  const who = email ?? "This person";
  switch (reason) {
    case "NOT_A_MEMBER":
      return new AppError(`${who} is no longer a member of this workspace`, 404, ErrorCodes.NOT_FOUND, { reason });
    case "MEMBERSHIP_SUSPENDED":
      return new AppError(`${who} is suspended in this workspace. Reinstate them first.`, 409, ErrorCodes.CONFLICT, { reason });
    case "SUPPORT_SEAT":
      return new AppError("Support seats do not get a workspace mailbox", 409, ErrorCodes.CONFLICT, { reason });
    case "ACCOUNT_DISABLED":
      return new AppError(`${who}'s account is disabled`, 409, ErrorCodes.CONFLICT, { reason });
    case "HAS_MAILBOX":
      return new AppError(`${who} already has a mailbox${mailboxAddress ? `: ${mailboxAddress}` : ""}`, 409, ErrorCodes.CONFLICT, { reason });
  }
}

interface MailContext {
  tenantId: string;
  userId: string;
  membershipId: string;
  role: MembershipRole;
  /** The console the session was opened for; absent for internal (system) contexts. */
  workspace?: MembershipRole;
  /** The membership's own role, which `role` may be narrowed from by the session. */
  membershipRole?: MembershipRole;
  email: string;
  requestId?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Stored archives that passed the check at download, so opening one again
 * doesn't unpack it again. Bounded: the oldest are forgotten first, and a
 * forgotten one is simply checked once more.
 */
const archivesPassed = (() => {
  const seen = new Set<string>();
  const LIMIT = 2_000;
  return {
    has: (id: string) => seen.has(id),
    add(id: string) {
      seen.add(id);
      if (seen.size > LIMIT) seen.delete(seen.values().next().value!);
    },
  };
})();

/**
 * What counts as a failed send.
 *
 * Deliberately narrower than "did not reach the inbox". A COMPLAINED event
 * means the message *did* arrive and the recipient objected; SUPPRESSED and
 * RATE_LIMITED mean Zoiko itself declined to send, which is a control working
 * rather than a delivery failing; DEFERRED is still in flight. Folding any of
 * them in would make the dashboard tile disagree with the delivery feed one
 * click away, which is worse than a narrower number.
 */
const FAILED_DELIVERY_TYPES = [
  "FAILED",
  "BOUNCED",
  "REJECTED",
  "BLOCKED",
  "PROVIDER_ERROR",
] as const satisfies readonly DeliveryEventType[];

type FailedDeliveryType = (typeof FAILED_DELIVERY_TYPES)[number];

/**
 * Failed-send counts for one workspace over a trailing window.
 *
 * Module-level rather than a method so the admin dashboard aggregate can call
 * it with a tenant id alone. Wrapping it as a method would have meant
 * assembling a whole MailContext — user, membership, role, email — none of
 * which this query reads, and a fabricated context is the kind of thing that
 * later gets trusted for authorization.
 */
export async function deliveryFailureSummary(tenantId: string, windowHours: number) {
  const since = new Date(Date.now() - windowHours * 3_600_000);

  const grouped = await prisma.deliveryEvent.groupBy({
    by: ["type"],
    where: {
      tenantId,
      type: { in: [...FAILED_DELIVERY_TYPES] },
      createdAt: { gte: since },
    },
    _count: { _all: true },
  });

  // Every failure type is present with an explicit zero, so the client never
  // has to distinguish "no failures of this kind" from "key absent".
  const byType = Object.fromEntries(
    FAILED_DELIVERY_TYPES.map((type) => [type, 0])
  ) as Record<FailedDeliveryType, number>;

  let failed = 0;
  for (const row of grouped) {
    const count = row._count._all;
    byType[row.type as FailedDeliveryType] = count;
    failed += count;
  }

  return { windowHours, since: since.toISOString(), failed, byType };
}

const messageInclude = {
  recipients: { orderBy: [{ type: "asc" as const }, { email: "asc" as const }] },
  attachments: {
    // scanStatus and threatCategory so the reading pane can show a blocked
    // file as blocked, instead of offering a download the server refuses.
    select: { id: true, fileName: true, contentType: true, sizeBytes: true, createdAt: true, scanStatus: true, threatCategory: true },
  },
  author: { select: { id: true, email: true, displayName: true } },
} satisfies Prisma.EmailMessageInclude;

/**
 * One row per person. An address in more than one field is kept in the first
 * of To, Cc, Bcc: it would otherwise be mailed, and counted against the
 * sending limits, twice.
 */
function recipientRows(input: CreateDraftInput | UpdateDraftInput) {
  if (!input.recipients) return undefined;
  const seen = new Set<string>();
  return (["to", "cc", "bcc"] as const).flatMap((key) =>
    input.recipients![key].flatMap((email) => {
      if (seen.has(email)) return [];
      seen.add(email);
      return [{ email, type: key.toUpperCase() as RecipientType }];
    })
  );
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

/**
 * Plain text with "> " quoting as HTML with nested blockquotes, so a reply to a
 * reply shows each earlier message one level further in rather than a quote
 * full of literal "&gt;" marks. The web app's composer does the same
 * (Frontend/lib/mail-quote.ts quotedTextToHtml).
 */
function quotedTextToHtml(text: string): string {
  let html = "";
  let depth = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = /^((?:>\s?)*)(.*)$/.exec(line)!;
    const level = (match[1]!.match(/>/g) ?? []).length;
    while (depth < level) {
      html += "<blockquote>";
      depth += 1;
    }
    while (depth > level) {
      html += "</blockquote>";
      depth -= 1;
    }
    html += `${escapeHtml(match[2]!)}<br>`;
  }
  while (depth > 0) {
    html += "</blockquote>";
    depth -= 1;
  }
  return html.replace(/(<br>)+(<\/blockquote>)/g, "$2");
}

/**
 * The original as a reply quotes it: "On <date>, <sender> wrote:" and its
 * text. Mail that arrived as HTML only has its markup stripped, so the quote
 * is never empty just because there was no text part.
 */
function quotedOriginal(source: {
  textBody: string | null;
  htmlBody: string | null;
  fromAddress: string | null;
  fromName?: string | null;
  sentAt: Date | null;
  createdAt: Date;
  author: { email: string };
}) {
  const text = (source.textBody?.trim()
    ? source.textBody
    : (source.htmlBody ?? "")
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
        .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\n{3,}/g, "\n\n")
  ).trim();
  const address = source.fromAddress ?? source.author.email;
  const sender = source.fromName ? `${source.fromName} <${address}>` : address;
  const when = (source.sentAt ?? source.createdAt).toUTCString();
  return { attribution: `On ${when}, ${sender} wrote:`, text };
}

export class MailService {
  private async mailbox(context: MailContext, tx: Prisma.TransactionClient = prisma) {
    return tx.mailbox.upsert({
      where: { membershipId: context.membershipId, tenantId: context.tenantId },
      create: {
        tenantId: context.tenantId,
        membershipId: context.membershipId,
        address: context.email.toLowerCase(),
        // Created implicitly on first use, so no admin chose anything: the
        // Member workspace plus every console the person's role reaches.
        // Without a mailbox the console gate already followed the role; the
        // mailbox this creates must not narrow that, or an Admin whose first
        // mail was read through the Member login would find the Admin console
        // closed at their next sign-in. Admin-created mailboxes take the
        // admin's selection (Member by default) instead.
        workspaces: resolveWorkspaces([
          "MEMBER",
          ...(context.membershipRole
            ? reachableWorkspaces(context.membershipRole)
            : context.workspace
              ? [context.workspace]
              : []),
        ]),
      },
      update: {},
    });
  }

  /**
   * The member of this workspace that a recipient address reaches.
   *
   * People are given mailbox addresses (info@temveris.com), not the email
   * they sign in with, so the mailbox address is tried first, then an alias
   * of a mailbox, and only then the sign-in email — the one key this used to
   * try. Matching on the sign-in email alone sent mail between two hosted
   * colleagues to "external", where it failed as
   * EXTERNAL_DELIVERY_NOT_CONFIGURED. Only active people with an active
   * membership in this workspace are returned, so a mailbox address never
   * reaches anyone outside it.
   */
  private async internalRecipient(
    tenantId: string,
    email: string,
    tx: Prisma.TransactionClient = prisma
  ): Promise<{ id: string; userId: string; user: { email: string } } | null> {
    const reachable = { status: "ACTIVE" as const, user: { status: "ACTIVE" as const } };
    const membershipSelect = { id: true, userId: true, user: { select: { email: true } } } as const;

    const byMailbox = await tx.mailbox.findFirst({
      where: { tenantId, address: { equals: email, mode: "insensitive" }, membershipId: { not: null }, membership: reachable },
      select: { membership: { select: membershipSelect } },
    });
    if (byMailbox?.membership) return byMailbox.membership;

    const byAlias = await tx.alias.findFirst({
      where: {
        tenantId,
        status: "ACTIVE",
        address: { equals: email, mode: "insensitive" },
        mailbox: { membershipId: { not: null }, membership: reachable },
      },
      select: { mailbox: { select: { membership: { select: membershipSelect } } } },
    });
    if (byAlias?.mailbox.membership) return byAlias.mailbox.membership;

    return tx.tenantMembership.findFirst({
      where: { tenantId, ...reachable, user: { email: { equals: email, mode: "insensitive" }, status: "ACTIVE" } },
      select: membershipSelect,
    });
  }

  /**
   * Which of these (lowercase) addresses internalRecipient would deliver
   * inside the workspace, for a whole list at once. The same three keys:
   * mailbox address, alias, sign-in email.
   */
  async internalAddresses(tenantId: string, emails: string[]): Promise<Set<string>> {
    if (emails.length === 0) return new Set();
    const reachable = { status: "ACTIVE" as const, user: { status: "ACTIVE" as const } };
    const [mailboxes, aliases, members] = await Promise.all([
      prisma.mailbox.findMany({
        where: { tenantId, address: { in: emails, mode: "insensitive" }, membershipId: { not: null }, membership: reachable },
        select: { address: true },
      }),
      prisma.alias.findMany({
        where: {
          tenantId,
          status: "ACTIVE",
          address: { in: emails, mode: "insensitive" },
          mailbox: { membershipId: { not: null }, membership: reachable },
        },
        select: { address: true },
      }),
      prisma.tenantMembership.findMany({
        where: { tenantId, status: "ACTIVE", user: { email: { in: emails, mode: "insensitive" }, status: "ACTIVE" } },
        select: { user: { select: { email: true } } },
      }),
    ]);
    return new Set(
      [...mailboxes.map((m) => m.address), ...aliases.map((a) => a.address), ...members.map((m) => m.user.email)].map((address) =>
        address.toLowerCase()
      )
    );
  }

  /**
   * The shared mailbox a draft was composed in, if it was, having re-checked
   * that the caller may still send from it.
   *
   * Re-checked rather than trusted from the row: a draft can sit for days and
   * §10 makes access revocation immediate, so an assignment removed in between
   * has to stop the edit as well as the send. Returns null for an ordinary
   * personal draft, and for anything the caller does not author — the callers
   * scope on authorship themselves and would 404 a moment later.
   */
  private async resolveDraftMailbox(messageId: string, context: MailContext) {
    const draft = await prisma.emailMessage.findFirst({
      where: {
        id: messageId,
        tenantId: context.tenantId,
        authorUserId: context.userId,
        status: "DRAFT",
      },
      select: { sentAsMailboxId: true },
    });
    if (!draft?.sentAsMailboxId) return null;
    return sharedMailboxService.resolveAccessibleMailbox(context, draft.sentAsMailboxId, "canSend");
  }

  async createDraft(input: CreateDraftInput, context: MailContext) {
    // Sending as a shared mailbox needs `canSend` on it. Resolved before the
    // transaction so a refusal costs nothing, and outside it because the
    // check reads rows this transaction has no reason to lock.
    const sendAs = input.sendAsMailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(
          context,
          input.sendAsMailboxId,
          "canSend"
        )
      : null;

    return prisma.$transaction(async (tx) => {
      const own = await this.mailbox(context, tx);
      // The draft lives in whichever mailbox it will be sent from, so a
      // shared draft is visible to everyone assigned to that mailbox rather
      // than hidden in the author's own folder.
      const mailbox = sendAs ? { id: sendAs.id } : own;
      // Sent from the mailbox address, not the sign-in email: the address is
      // what recipients see and reply to.
      const from = sendAs?.address ?? own.address;
      const now = new Date();
      const thread = await tx.messageThread.create({
        data: {
          tenantId: context.tenantId,
          subjectNormalized: normalizeSubject(input.subject),
          participants: uniqueParticipants([
            from,
            ...input.recipients.to,
            ...input.recipients.cc,
            ...input.recipients.bcc,
          ]),
          firstMessageAt: now,
          lastMessageAt: now,
        },
      });
      const message = await tx.emailMessage.create({
        data: {
          tenantId: context.tenantId,
          authorUserId: context.userId,
          threadId: thread.id,
          subject: input.subject,
          textBody: input.textBody,
          htmlBody: input.htmlBody,
          // §10: the actor is authorUserId, the mailbox is this. Both are
          // needed to answer "who sent that, as whom".
          sentAsMailboxId: sendAs?.id ?? null,
          fromAddress: from,
          recipients: {
            create: recipientRows(input)!.map((recipient) => ({ ...recipient, tenantId: context.tenantId })),
          },
          mailboxItems: {
            create: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS", isRead: true },
          },
        },
        include: messageInclude,
      });
      // §6.7/§6.8: every address involved becomes a resolvable participant,
      // and the thread's denormalised list is written from the same pass so
      // the two cannot drift.
      const canonical = await participantService.recordThreadParticipation(
        {
          tenantId: context.tenantId,
          threadId: thread.id,
          messageId: message.id,
          addresses: [
            { email: from, role: "SENDER" },
            ...input.recipients.to.map((email) => ({ email, role: "RECIPIENT" as const })),
            ...input.recipients.cc.map((email) => ({ email, role: "CC" as const })),
            ...input.recipients.bcc.map((email) => ({ email, role: "BCC" as const })),
          ],
        },
        tx
      );
      await tx.messageThread.update({
        where: { id: thread.id, tenantId: context.tenantId },
        data: { participants: canonical },
      });

      await this.audit(tx, context, "MAIL_DRAFT_CREATED", message.id);
      return message;
    });
  }

  async updateDraft(messageId: string, input: UpdateDraftInput, context: MailContext) {
    // A send-as draft sits in the shared mailbox, so it cannot be found by
    // looking in the author's own. Authorship still scopes the edit — only
    // the author may change their draft — and the mailbox clause asks only
    // that the draft still be a draft somewhere.
    const shared = await this.resolveDraftMailbox(messageId, context);

    return prisma.$transaction(async (tx) => {
      const mailbox = shared ?? (await this.mailbox(context, tx));
      const draft = await tx.emailMessage.findFirst({
        where: {
          id: messageId,
          tenantId: context.tenantId,
          authorUserId: context.userId,
          status: "DRAFT",
          mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS" } },
        },
      });
      if (!draft) throw new AppError("Draft not found", 404, ErrorCodes.NOT_FOUND);

      const recipients = recipientRows(input);
      if (recipients) {
        await tx.messageRecipient.deleteMany({ where: { tenantId: context.tenantId, messageId } });
        await tx.messageRecipient.createMany({
          data: recipients.map((recipient) => ({ ...recipient, tenantId: context.tenantId, messageId })),
        });
      }
      const message = await tx.emailMessage.update({
        where: { id: draft.id, tenantId: context.tenantId },
        data: { subject: input.subject, textBody: input.textBody, htmlBody: input.htmlBody },
        include: messageInclude,
      });
      if (draft.threadId) {
        const allRecipients = await tx.messageRecipient.findMany({
          where: { tenantId: context.tenantId, messageId },
          select: { email: true },
        });
        // Recorded again on edit, not only at creation: a draft's recipients
        // change while it is being written, and the thread's participant list
        // has to describe the message as it now stands.
        const canonical = await participantService.recordThreadParticipation(
          {
            tenantId: context.tenantId,
            threadId: draft.threadId,
            messageId: message.id,
            addresses: [
              // The draft's own from-address when it is being sent as a
              // shared mailbox, otherwise the author.
              { email: message.fromAddress ?? context.email, role: "SENDER" },
              ...allRecipients.map((recipient) => ({
                email: recipient.email,
                role: "RECIPIENT" as const,
              })),
            ],
          },
          tx
        );
        await tx.messageThread.update({
          where: { id: draft.threadId, tenantId: context.tenantId },
          data: {
            subjectNormalized: normalizeSubject(message.subject),
            participants: canonical,
          },
        });
      }
      return message;
    });
  }

  async deleteDraft(messageId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const draft = await prisma.emailMessage.findFirst({
      where: {
        id: messageId,
        tenantId: context.tenantId,
        authorUserId: context.userId,
        status: "DRAFT",
        mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS" } },
      },
      select: { id: true, threadId: true },
    });
    if (!draft) throw new AppError("Draft not found", 404, ErrorCodes.NOT_FOUND);

    // Drafts are soft-deleted into TRASH so they remain recoverable, exactly
    // like trashed mail — and only a permanent delete from trash removes them.
    await prisma.$transaction(async (tx) => {
      const trashed = await tx.mailboxMessage.updateMany({
        where: {
          tenantId: context.tenantId,
          mailboxId: mailbox.id,
          messageId: draft.id,
          folder: "DRAFTS",
        },
        data: { folder: "TRASH" },
      });
      if (trashed.count === 0) throw new AppError("Draft not found", 404, ErrorCodes.NOT_FOUND);
      await this.audit(tx, context, "MAIL_DRAFT_TRASHED", draft.id, { folder: "TRASH" });
    });
    return { deleted: true };
  }

  /**
   * A message the caller can see, in their own mailbox or in a shared one.
   *
   * `mailboxId` names a shared mailbox, and reading out of it needs `canRead`
   * on it — the same check the list and detail reads make.
   */
  private async accessibleMessage(messageId: string, context: MailContext, mailboxId?: string) {
    const mailbox = mailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, mailboxId, "canRead")
      : await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId },
      include: { message: { include: { recipients: true, author: { select: { email: true } }, thread: { select: { participants: true } } } } },
    });
    if (!item) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    return { mailbox, message: item.message };
  }

  async createReply(
    messageId: string,
    input: { textBody?: string | null; htmlBody?: string | null; sendAsMailboxId?: string; includesQuote?: boolean },
    replyAll: boolean,
    context: MailContext
  ) {
    // Sending as a shared mailbox needs send on it; the source is read out of
    // that same mailbox, which needs read. Both are asked for, because the two
    // permissions are separable and one does not imply the other.
    const sendAs = input.sendAsMailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, input.sendAsMailboxId, "canSend")
      : null;
    const { mailbox, message: source } = await this.accessibleMessage(
      messageId,
      context,
      input.sendAsMailboxId
    );
    if (!source.threadId) throw new AppError("Source message has no thread", 409, ErrorCodes.CONFLICT);
    // The person's own mailbox address is who they are in mail; their
    // sign-in email is only how they log in.
    const ownAddress = (await this.mailbox(context)).address.toLowerCase();
    // The addresses that are "us" for this reply. With a send-as that includes
    // the shared address, or reply-all would put the team mailbox in its own
    // reply's To line.
    const ours = new Set([context.email.toLowerCase(), ownAddress]);
    if (sendAs) ours.add(sendAs.address.toLowerCase());
    const self = (sendAs?.address ?? ownAddress).toLowerCase();
    // Reply to the address the message came from. The author's sign-in email
    // is the wrong target: for a colleague it is their personal login, and
    // for imported mail it is not the sender at all.
    const author = (source.fromAddress ?? source.author.email).toLowerCase();
    // Replying to a message we sent ourselves (from Sent, or our own message
    // in a thread) continues the conversation with the people it went to, as
    // every mail client does: its To recipients, plus Cc on reply-all.
    // Replying to the sender instead meant replying to ourselves — which was
    // then removed, leaving "Reply has no eligible recipient".
    const fromUs = ours.has(author);
    const to = new Set<string>();
    const cc = new Set<string>();
    if (!fromUs) to.add(author);
    if (replyAll || fromUs) {
      for (const recipient of source.recipients) {
        const email = recipient.email.toLowerCase();
        if (ours.has(email) || recipient.type === "BCC") continue;
        if (recipient.type === "CC") {
          if (replyAll) cc.add(email);
        } else {
          to.add(email);
        }
      }
    }
    for (const email of to) cc.delete(email);
    if (to.size === 0) throw new AppError("Reply has no eligible recipient", 400, ErrorCodes.VALIDATION_ERROR);
    const subject = /^re:/i.test(source.subject) ? source.subject : `Re: ${source.subject}`;
    const quote = input.includesQuote ? null : quotedOriginal(source);
    const textBody = quote
      ? `${input.textBody ?? ""}\n\n${quote.attribution}\n${quote.text.split("\n").map((line) => `> ${line}`).join("\n")}`.trim()
      : input.textBody ?? "";
    const htmlBody = !input.htmlBody
      ? null
      : quote
        ? `${input.htmlBody}<p>${escapeHtml(quote.attribution)}</p><blockquote>${quotedTextToHtml(quote.text)}</blockquote>`
        : input.htmlBody;

    return prisma.$transaction(async (tx) => {
      const draft = await tx.emailMessage.create({
        data: {
          tenantId: context.tenantId,
          authorUserId: context.userId,
          threadId: source.threadId,
          subject,
          textBody,
          htmlBody,
          // §10, as on any other send-as draft.
          sentAsMailboxId: sendAs?.id ?? null,
          fromAddress: self,
          recipients: {
            create: [
              ...[...to].map((email) => ({ tenantId: context.tenantId, email, type: "TO" as const })),
              ...[...cc].map((email) => ({ tenantId: context.tenantId, email, type: "CC" as const })),
            ],
          },
          mailboxItems: { create: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS", isRead: true } },
        },
        include: messageInclude,
      });
      await participantService.recordThreadParticipation(
        {
          tenantId: context.tenantId,
          threadId: source.threadId!,
          messageId: draft.id,
          addresses: [
            { email: self, role: "SENDER" },
            ...[...to].map((email) => ({ email, role: "RECIPIENT" as const })),
            ...[...cc].map((email) => ({ email, role: "CC" as const })),
          ],
        },
        tx
      );
      await tx.messageThread.update({
        where: { id: source.threadId!, tenantId: context.tenantId },
        data: {
          messageCount: { increment: 1 },
          // The existing addresses are carried forward rather than replaced:
          // a reply narrows the recipient list, and the thread should still
          // remember everyone who has been in it.
          participants: uniqueParticipants([
            ...(Array.isArray(source.thread?.participants) ? source.thread.participants.filter((value): value is string => typeof value === "string") : []),
            self,
            ...to,
            ...cc,
          ]),
        },
      });
      await this.audit(tx, context, replyAll ? "MAIL_REPLY_ALL_DRAFT_CREATED" : "MAIL_REPLY_DRAFT_CREATED", draft.id, {
        sourceMessageId: source.id,
        threadId: source.threadId,
        sentAsMailboxId: sendAs?.id ?? null,
      });
      return draft;
    });
  }

  async createForward(
    messageId: string,
    { includesQuote, ...input }: Omit<CreateDraftInput, "subject"> & { includesQuote?: boolean },
    context: MailContext
  ) {
    // createDraft below does the canSend check and the §10 recording; here the
    // only extra question is which mailbox the forwarded message is read from.
    const { message: source } = await this.accessibleMessage(
      messageId,
      context,
      input.sendAsMailboxId
    );
    const subject = /^fwd:/i.test(source.subject) ? source.subject : `Fwd: ${source.subject}`;
    const textBody = includesQuote
      ? input.textBody ?? ""
      : `${input.textBody ?? ""}\n\n--- Forwarded message ---\nFrom: ${source.fromAddress ?? source.author.email}\nSubject: ${source.subject}\n\n${quotedOriginal(source).text}`.trim();
    const draft = await this.createDraft({ ...input, subject, textBody, htmlBody: input.htmlBody ?? null }, context);
    await auditService.record({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      eventType: "MAIL_FORWARD_DRAFT_CREATED",
      targetType: "EmailMessage",
      targetId: draft.id,
      requestId: context.requestId,
      metadata: { sourceMessageId: source.id },
    });
    return draft;
  }

  async schedule(messageId: string, scheduledAt: Date, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const draft = await prisma.emailMessage.findFirst({
      where: {
        id: messageId,
        tenantId: context.tenantId,
        authorUserId: context.userId,
        status: "DRAFT",
        mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS" } },
        recipients: { some: { tenantId: context.tenantId, type: "TO" } },
      },
      select: { id: true },
    });
    if (!draft) throw new AppError("Sendable draft not found", 404, ErrorCodes.NOT_FOUND);
    return prisma.$transaction(async (tx) => {
      const scheduled = await tx.emailMessage.update({
        where: { id: draft.id, tenantId: context.tenantId },
        data: { status: "SCHEDULED", scheduledAt, scheduleAttempts: 0, scheduleLastError: null },
        include: messageInclude,
      });
      await this.audit(tx, context, "MAIL_SEND_SCHEDULED", draft.id, { scheduledAt: scheduledAt.toISOString() });
      return scheduled;
    });
  }

  async cancelSchedule(messageId: string, context: MailContext) {
    const scheduled = await prisma.emailMessage.findFirst({
      where: { id: messageId, tenantId: context.tenantId, authorUserId: context.userId, status: "SCHEDULED" },
      select: { id: true },
    });
    if (!scheduled) throw new AppError("Scheduled message not found", 404, ErrorCodes.NOT_FOUND);
    return prisma.$transaction(async (tx) => {
      const draft = await tx.emailMessage.update({
        where: { id: scheduled.id, tenantId: context.tenantId },
        data: { status: "DRAFT", scheduledAt: null, scheduleAttempts: 0, scheduleLastError: null },
        include: messageInclude,
      });
      await this.audit(tx, context, "MAIL_SEND_SCHEDULE_CANCELLED", scheduled.id);
      return draft;
    });
  }

  send(messageId: string, context: MailContext) {
    return this.deliver(messageId, context, ["DRAFT"]);
  }

  private async deliver(messageId: string, context: MailContext, allowedStatuses: MessageStatus[]) {
    const draft = await prisma.emailMessage.findFirst({
      where: {
        id: messageId,
        tenantId: context.tenantId,
        authorUserId: context.userId,
        status: { in: allowedStatuses },
      },
      include: { recipients: true },
    });
    if (!draft) throw new AppError("Draft not found", 404, ErrorCodes.NOT_FOUND);
    if (!draft.recipients.some((recipient) => recipient.type === "TO")) {
      throw new AppError("At least one TO recipient is required", 400, ErrorCodes.VALIDATION_ERROR);
    }
    const externalEmails: string[] = [];
    for (const recipient of draft.recipients) {
      const internal = await this.internalRecipient(context.tenantId, recipient.email);
      if (!internal) externalEmails.push(recipient.email);
      const decision = await policyService.evaluate({
        type: "SENDING",
        context: { recipient: { email: recipient.email, external: !internal }, sender: { role: context.role } },
      }, context);
      if (decision.effect === "DENY") {
        await auditService.record({
          tenantId: context.tenantId,
          actorUserId: context.userId,
          eventType: "MAIL_SEND_POLICY_DENIED",
          targetType: "EmailMessage",
          targetId: draft.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { reason: decision.reason, recipientDomain: recipient.email.split("@")[1] ?? null },
        });
        throw new AppError(`Sending denied by tenant policy (${decision.reason})`, 403, ErrorCodes.FORBIDDEN);
      }
    }

    // The domain the message is sent from — the mailbox address — not the
    // domain of the address the person signs in with. Checked only when the
    // message leaves Zoiko: SPF, DKIM and DMARC authenticate mail to outside
    // servers, and mail between Zoiko mailboxes never reaches one, so a
    // domain still completing them must not stop colleagues writing to each
    // other.
    const senderDomain = externalEmails.length > 0
      ? (draft.fromAddress ?? context.email).split("@")[1]?.toLowerCase()
      : undefined;
    if (senderDomain) {
      const configuredDomain = await prisma.mailDomain.findFirst({
        where: { tenantId: context.tenantId, domainName: senderDomain, type: "CUSTOM" },
        select: { id: true, sendingEnabled: true },
      });
      if (configuredDomain && !configuredDomain.sendingEnabled) {
        await auditService.record({
          tenantId: context.tenantId,
          actorUserId: context.userId,
          eventType: "DOMAIN_SEND_BLOCKED",
          targetType: "MailDomain",
          targetId: configuredDomain.id,
          requestId: context.requestId,
          metadata: { reason: "DNS_AUTHENTICATION_INCOMPLETE" },
        });
        throw new AppError(
          "Custom-domain sending is blocked until TXT, SPF, DKIM and DMARC checks pass",
          403,
          ErrorCodes.FORBIDDEN
        );
      }
    }
    await deliveryProtectionService.assertRecipientsAllowed(context.tenantId, externalEmails);

    // The mailbox the message is actually sent from. For a shared-mailbox
    // send that is the shared mailbox, so its warm-up ladder, send caps and
    // SENT folder are the ones used — charging a team send against the
    // author's personal limits would let a team bypass its own cap, and the
    // sent copy would land where their colleagues cannot see it.
    //
    // Re-checked here rather than trusted from the draft: a draft can sit for
    // days, and access may have been revoked in between (§10).
    const senderMailbox = draft.sentAsMailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(
          context,
          draft.sentAsMailboxId,
          "canSend"
        )
      : await this.mailbox(context);
    const warmupReserved = senderMailbox.sendSuspendedAt
      ? true
      : await deliveryProtectionService.reserveWarmup(
        senderMailbox.id,
        context.tenantId,
        externalEmails.length
      );
    if (!warmupReserved) {
      await auditService.record({
        tenantId: context.tenantId,
        actorUserId: context.userId,
        eventType: "MAIL_WARMUP_THROTTLED",
        targetType: "Mailbox",
        targetId: senderMailbox.id,
        requestId: context.requestId,
        metadata: { externalRecipientCount: externalEmails.length },
      });
      throw new AppError("Mailbox warm-up daily limit exceeded", 429, ErrorCodes.RATE_LIMIT_EXCEEDED);
    }
    const reservation = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE "mailboxes"
      SET "send_recipient_count" = CASE
            WHEN "send_window_started_at" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - (${env.MAIL_SEND_WINDOW_MS} * INTERVAL '1 millisecond')
            THEN ${draft.recipients.length}
            ELSE "send_recipient_count" + ${draft.recipients.length}
          END,
          "send_window_started_at" = CASE
            WHEN "send_window_started_at" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - (${env.MAIL_SEND_WINDOW_MS} * INTERVAL '1 millisecond')
            THEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            ELSE "send_window_started_at"
          END,
          "updated_at" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      WHERE "id" = ${senderMailbox.id}::uuid
        AND "tenant_id" = ${context.tenantId}::uuid
        AND "send_suspended_at" IS NULL
        AND (
          "send_window_started_at" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - (${env.MAIL_SEND_WINDOW_MS} * INTERVAL '1 millisecond')
          OR "send_recipient_count" + ${draft.recipients.length} <= ${env.MAIL_MAX_RECIPIENTS_PER_WINDOW}
        )
      RETURNING "id"
    `);
    if (reservation.length === 0) {
      const current = await prisma.mailbox.findFirst({
        where: { id: senderMailbox.id, tenantId: context.tenantId },
        select: { sendSuspendedAt: true, sendSuspensionReason: true },
      });
      const suspended = Boolean(current?.sendSuspendedAt);
      await auditService.record({
        tenantId: context.tenantId,
        actorUserId: context.userId,
        eventType: suspended ? "MAIL_SEND_SUSPENDED_DENIED" : "MAIL_SEND_RATE_LIMITED",
        targetType: "Mailbox",
        targetId: senderMailbox.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: suspended
          ? { reason: current?.sendSuspensionReason ?? "Sending suspended" }
          : { recipientCount: draft.recipients.length, windowMs: env.MAIL_SEND_WINDOW_MS },
      });
      throw new AppError(
        suspended ? "Mailbox sending is suspended" : "Mailbox sending rate limit exceeded",
        suspended ? 403 : 429,
        suspended ? ErrorCodes.FORBIDDEN : ErrorCodes.RATE_LIMIT_EXCEEDED
      );
    }

    // Colleagues who received it, told after the commit so nobody is notified
    // of a message that then rolled back.
    const deliveredTo = new Set<string>();
    try {
      const sent = await prisma.$transaction(async (tx) => {
        const sentAt = new Date();
        const recipients = await tx.messageRecipient.findMany({
          where: { tenantId: context.tenantId, messageId },
        });

        for (const recipient of recipients) {
          const membership = await this.internalRecipient(context.tenantId, recipient.email, tx);
          if (membership) {
            const recipientMailbox = await this.mailbox({
              ...context,
              userId: membership.userId,
              membershipId: membership.id,
              email: membership.user.email,
            }, tx);
            if (recipientMailbox.id !== senderMailbox.id) {
              deliveredTo.add(membership.userId);
              await tx.mailboxMessage.upsert({
                where: {
                  mailboxId_messageId: { mailboxId: recipientMailbox.id, messageId },
                  tenantId: context.tenantId,
                },
                create: { tenantId: context.tenantId, mailboxId: recipientMailbox.id, messageId, folder: "INBOX" },
                update: { folder: "INBOX" },
              });
            }
            await tx.messageRecipient.update({
              where: { id: recipient.id, tenantId: context.tenantId },
              data: { recipientMembershipId: membership.id, deliveryStatus: "DELIVERED" },
            });
            await tx.deliveryEvent.create({
              data: {
                tenantId: context.tenantId,
                messageId,
                recipientId: recipient.id,
                type: "DELIVERED",
                metadata: { transport: "INTERNAL" },
              },
            });
          } else {
            await tx.messageRecipient.update({
              where: { id: recipient.id, tenantId: context.tenantId },
              data: { deliveryStatus: "QUEUED" },
            });
            await tx.deliveryEvent.create({
              data: {
                tenantId: context.tenantId,
                messageId,
                recipientId: recipient.id,
                type: "QUEUED",
                metadata: { transport: "EXTERNAL_PROVIDER_PENDING" },
              },
            });
          }
        }

        await tx.mailboxMessage.update({
          where: {
            mailboxId_messageId: { mailboxId: senderMailbox.id, messageId },
            tenantId: context.tenantId,
          },
          data: { folder: "SENT", isRead: true },
        });

        // Decide the honest status by looking at what will actually happen.
        // Three cases:
        //   1. No external recipients          → SENT   (delivered in-DB above)
        //   2. External + we enqueue SMTP      → SENDING (worker will flip to SENT)
        //   3. External but nothing to send it → FAILED  (no silent black holes)
        const hasExternalRecipients = await tx.messageRecipient.count({
          where: { tenantId: context.tenantId, messageId, recipientMembershipId: null },
        }) > 0;

        // The relay sends for every mailbox; without one, only the single
        // legacy provider member can reach outside addresses.
        const canEnqueueSmtp = outboundAvailable(context);

        let status: MessageStatus;
        let scheduleLastError: string | null = null;
        let messageSentAt: Date | null = null;

        if (!hasExternalRecipients) {
          status = "SENT";
          messageSentAt = sentAt;
        } else if (canEnqueueSmtp) {
          status = "SENDING";
          // sentAt stays null — the worker sets it on real SMTP success.
        } else {
          // Nothing exists to carry the external half of this message.
          //
          // Two corrections to the original shape of this branch, which
          // marked the whole message FAILED. It reported a message as failed
          // when its internal recipients had demonstrably received it a few
          // lines above, and it left those external recipients reading QUEUED
          // — "in flight" — while the message said FAILED, so the two levels
          // contradicted each other.
          //
          // Per-recipient status is the level that can tell the truth here, so
          // the black hole is recorded there: the external recipients fail,
          // and the message is only failed when nobody received it at all.
          const externals = await tx.messageRecipient.findMany({
            where: { tenantId: context.tenantId, messageId, recipientMembershipId: null },
            select: { id: true },
          });
          const deliveredCount = await tx.messageRecipient.count({
            where: { tenantId: context.tenantId, messageId, deliveryStatus: "DELIVERED" },
          });

          await tx.messageRecipient.updateMany({
            where: { tenantId: context.tenantId, messageId, recipientMembershipId: null },
            data: { deliveryStatus: "FAILED" },
          });
          await tx.deliveryEvent.createMany({
            data: externals.map((recipient) => ({
              tenantId: context.tenantId,
              messageId,
              recipientId: recipient.id,
              type: "FAILED" as const,
              failureCode: "EXTERNAL_DELIVERY_NOT_CONFIGURED",
              failureReason: "External delivery is not configured for this tenant",
            })),
          });

          status = deliveredCount > 0 ? "SENT" : "FAILED";
          messageSentAt = deliveredCount > 0 ? sentAt : null;
          scheduleLastError = "External delivery is not configured for this tenant";
        }

        const message = await tx.emailMessage.update({
          where: { id: messageId, tenantId: context.tenantId },
          data: {
            status,
            sentAt: messageSentAt,
            scheduledAt: null,
            scheduleLastError,
            // Drafts saved before senders were recorded by mailbox address.
            ...(draft.fromAddress ? {} : { fromAddress: senderMailbox.address }),
          },
          include: messageInclude,
        });

        if (message.threadId && messageSentAt) {
          await tx.messageThread.update({
            where: { id: message.threadId, tenantId: context.tenantId },
            data: { lastMessageAt: messageSentAt },
          });
        }

        if (status === "SENDING") {
          await jobService.enqueue({
            tenantId: context.tenantId,
            userId: context.userId,
            type: "SMTP_SEND",
            payload: { messageId },
            idempotencyKey: `smtp-send:${messageId}`,
          }, tx);
        }

        // await this.audit(tx, context, "MAIL_SENT", message.id, { recipientCount: recipients.length });
        // §10: "all shared mailbox sends must capture actor_user_id and
      // mailbox_id". The actor is already the audit actor; the mailbox has to
      // be said explicitly, or the record cannot answer who sent that as the
      // support address.
      await this.audit(tx, context, "MAIL_SENT", message.id, {
        recipientCount: recipients.length,
        sentAsMailboxId: draft.sentAsMailboxId ?? null,
        sentAsAddress: draft.sentAsMailboxId ? senderMailbox.address : null,
      });
        return message;
      });
      // The recipient's open inbox refreshes on this (useMemberShell), so a
      // colleague's mail appears without a reload.
      for (const userId of deliveredTo) {
        sseManager.sendToUser(userId, {
          type: "NEW_MAIL",
          tenantId: context.tenantId,
          userId,
          payload: { count: 1, folder: "INBOX", messageId },
        });
      }
      return sent;
    } catch (error) {
      await prisma.deliveryEvent.createMany({
        data: draft.recipients.map((recipient) => ({
          tenantId: context.tenantId,
          messageId,
          recipientId: recipient.id,
          type: "FAILED" as const,
          failureCode: "INTERNAL_SEND_FAILURE",
          failureReason: "The message could not be processed",
        })),
      });
      throw error;
    }
  }

  async processDueScheduled(limit = 25) {
    // The scheduler sweeps due messages across every workspace (AC-004).
    return withCrossTenant(async () => {
      const due = await prisma.emailMessage.findMany({
        where: { status: "SCHEDULED", scheduledAt: { lte: new Date() } },
        select: { id: true, tenantId: true, authorUserId: true },
        orderBy: { scheduledAt: "asc" },
        take: Math.min(Math.max(limit, 1), 100),
      });
      let sent = 0;
      let failed = 0;
      for (const candidate of due) {
        const claimed = await prisma.emailMessage.updateMany({
          where: {
            id: candidate.id,
            tenantId: candidate.tenantId,
            status: "SCHEDULED",
            scheduledAt: { lte: new Date() },
          },
          data: { status: "SENDING", scheduleAttempts: { increment: 1 } },
        });
        if (claimed.count === 0) continue;

        const membership = await prisma.tenantMembership.findFirst({
          where: {
            tenantId: candidate.tenantId,
            userId: candidate.authorUserId,
            status: "ACTIVE",
            tenant: { status: "ACTIVE" },
            user: { status: "ACTIVE" },
          },
          include: { user: { select: { email: true } } },
        });
        if (!membership) {
          await prisma.emailMessage.update({
            where: { id: candidate.id, tenantId: candidate.tenantId },
            data: { status: "FAILED", scheduleLastError: "Sender membership is inactive" },
          });
          failed += 1;
          continue;
        }

        const workerContext: MailContext = {
          tenantId: candidate.tenantId,
          userId: candidate.authorUserId,
          membershipId: membership.id,
          role: membership.role,
          email: membership.user.email,
        };
        try {
          await this.deliver(candidate.id, workerContext, ["SENDING"]);
          sent += 1;
        } catch (error) {
          const current = await prisma.emailMessage.findFirst({
            where: { id: candidate.id, tenantId: candidate.tenantId },
            select: { scheduleAttempts: true },
          });
          const terminal = (current?.scheduleAttempts ?? env.MAIL_SCHEDULE_MAX_ATTEMPTS) >= env.MAIL_SCHEDULE_MAX_ATTEMPTS;
          const message = error instanceof Error ? error.message.slice(0, 1000) : "Scheduled send failed";
          await prisma.emailMessage.update({
            where: { id: candidate.id, tenantId: candidate.tenantId },
            data: {
              status: terminal ? "FAILED" : "SCHEDULED",
              scheduledAt: terminal ? null : new Date(Date.now() + 30_000),
              scheduleLastError: message,
            },
          });
          await auditService.record({
            tenantId: candidate.tenantId,
            actorUserId: candidate.authorUserId,
            eventType: terminal ? "MAIL_SCHEDULE_FAILED" : "MAIL_SCHEDULE_RETRY",
            targetType: "EmailMessage",
            targetId: candidate.id,
            metadata: { error: message, attempt: current?.scheduleAttempts ?? null },
          });
          failed += 1;
        }
      }
      return { claimed: due.length, sent, failed };
    });
  }

  async listDeliveryEvents(messageId: string, context: MailContext) {
    const message = await prisma.emailMessage.findFirst({
      where: { id: messageId, tenantId: context.tenantId, authorUserId: context.userId },
      select: { id: true },
    });
    if (!message) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    return prisma.deliveryEvent.findMany({
      where: { tenantId: context.tenantId, messageId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  /**
   * Tenant-wide delivery event feed for OWNER/ADMIN (unlike the per-message
   * variant above, which scopes to the authoring user). Read-only reporting:
   * no payload bodies are exposed, only routing metadata.
   */
  async adminListDeliveryEvents(
    input: { type?: string; limit?: number },
    context: MailContext
  ) {
    const events = await prisma.deliveryEvent.findMany({
      where: {
        tenantId: context.tenantId,
        ...(input.type ? { type: input.type as Prisma.DeliveryEventWhereInput["type"] } : {}),
      },
      select: {
        id: true,
        type: true,
        failureCode: true,
        failureReason: true,
        providerEventId: true,
        metadata: true,
        createdAt: true,
        message: {
          select: {
            id: true,
            subject: true,
            fromAddress: true,
            status: true,
            recipients: { select: { email: true, type: true, deliveryStatus: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: Math.min(input.limit ?? 50, 200),
    });

    return events.map((e) => ({
      id: e.id,
      type: e.type,
      failureCode: e.failureCode,
      failureReason: e.failureReason,
      providerEventId: e.providerEventId,
      metadata: e.metadata ?? null,
      createdAt: e.createdAt,
      messageId: e.message?.id ?? null,
      subject: e.message?.subject ?? null,
      fromAddress: e.message?.fromAddress ?? null,
      recipients: e.message?.recipients ?? [],
    }));
  }

  /**
   * Failed-send counts over a trailing window, for the admin dashboard tile.
   *
   * A count rather than a page of rows, for two reasons. The tile needs one
   * number, and the feed above caps at 200 — so counting rows client-side
   * would silently under-report the moment a workspace had more failures than
   * the page size, which is exactly when the number matters most.
   *
   * `byType` is returned alongside the total so the tile can explain itself
   * without a second call: "3 bounced, 1 rejected" is actionable where a bare
   * 4 is not.
   */
  adminDeliveryFailureSummary(input: { windowHours: number }, context: MailContext) {
    return deliveryFailureSummary(context.tenantId, input.windowHours);
  }

  async updateSendingStatus(
    mailboxId: string,
    input: { suspended: boolean; reason?: string },
    context: MailContext
  ) {
    const mailbox = await prisma.mailbox.findFirst({
      where: { id: mailboxId, tenantId: context.tenantId },
      select: { id: true },
    });
    if (!mailbox) throw new AppError("Mailbox not found", 404, ErrorCodes.NOT_FOUND);
    const updated = await prisma.mailbox.update({
      where: { id: mailbox.id, tenantId: context.tenantId },
      data: {
        sendSuspendedAt: input.suspended ? new Date() : null,
        sendSuspensionReason: input.suspended ? input.reason : null,
        ...(!input.suspended ? { sendRecipientCount: 0, sendWindowStartedAt: new Date() } : {}),
      },
      select: {
        id: true,
        address: true,
        sendSuspendedAt: true,
        sendSuspensionReason: true,
        sendRecipientCount: true,
        sendWindowStartedAt: true,
      },
    });
    await auditService.record({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      eventType: input.suspended ? "MAILBOX_SENDING_SUSPENDED" : "MAILBOX_SENDING_RESUMED",
      targetType: "Mailbox",
      targetId: mailbox.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: input.suspended ? { reason: input.reason! } : undefined,
    });
    return updated;
  }

  async list(filters: ListMailInput, context: MailContext) {
    // No mailboxId means the caller's own mailbox, which is what every
    // existing caller gets. With one, the caller must hold read on that
    // shared mailbox — a tenant role does not substitute for the
    // assignment (Security §9, §10).
    const mailbox = filters.mailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, filters.mailboxId, "canRead")
      : await this.mailbox(context);

    const now = new Date();

    // `folder` on the filter is either a real MailFolder column value, or
    // one of three view filters the folder rail needs that don't map onto
    // the column 1:1:
    //  - SNOOZED never moves a row out of INBOX (see the schema comment on
    //    snoozedUntil) — it's the same rows as INBOX, just filtered the
    //    opposite way on snoozedUntil.
    //  - SCHEDULED is still a DRAFTS row until the scheduler actually sends
    //    it; only message.status tells the two apart.
    //  - STARRED spans every folder except TRASH and SPAM.
    // Plain INBOX must, as the mirror image of SNOOZED, exclude anything
    // currently snoozed — that's the whole mechanism by which snoozing
    // hides a message.
    let folderWhere: Record<string, unknown>;
    let messageStatusFilter: "DRAFT" | "SCHEDULED" | undefined;
    switch (filters.folder) {
      case "SNOOZED":
        folderWhere = { folder: "INBOX", snoozedUntil: { gt: now } };
        break;
      case "SCHEDULED":
        folderWhere = { folder: "DRAFTS" };
        messageStatusFilter = "SCHEDULED";
        break;
      case "STARRED":
        folderWhere = { isStarred: true, folder: { notIn: ["TRASH", "SPAM"] as const } };
        break;
      case "INBOX":
        folderWhere = { folder: "INBOX", OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] };
        break;
      case "DRAFTS":
        folderWhere = { folder: "DRAFTS" };
        messageStatusFilter = "DRAFT";
        break;
      default:
        folderWhere = { folder: filters.folder };
    }

    const hasMessageFilter = Boolean(
      filters.q || filters.from || filters.to || filters.hasAttachment ||
      filters.dateAfter || filters.dateBefore || messageStatusFilter
    );

    const where = {
      tenantId: context.tenantId,
      mailboxId: mailbox.id,
      ...folderWhere,
      ...(filters.starredOnly ? { isStarred: true } : {}),
      ...(filters.unreadOnly ? { isRead: false } : {}),
      ...(filters.labelId ? {
        labels: { some: { tenantId: context.tenantId, labelId: filters.labelId } },
      } : {}),
      ...(hasMessageFilter ? {
        message: {
          ...(messageStatusFilter ? { status: messageStatusFilter } : {}),
          ...(filters.q ? {
            OR: [
              { subject: { contains: filters.q, mode: "insensitive" as const } },
              { textBody: { contains: filters.q, mode: "insensitive" as const } },
              { fromAddress: { contains: filters.q, mode: "insensitive" as const } },
              { fromName: { contains: filters.q, mode: "insensitive" as const } },
              { recipients: { some: { email: { contains: filters.q, mode: "insensitive" as const } } } },
            ],
          } : {}),
          ...(filters.from ? {
            OR: [
              { fromAddress: { contains: filters.from, mode: "insensitive" as const } },
              { fromName: { contains: filters.from, mode: "insensitive" as const } },
            ],
          } : {}),
          ...(filters.to ? {
            recipients: { some: { email: { contains: filters.to, mode: "insensitive" as const } } },
          } : {}),
          ...(filters.hasAttachment ? {
            attachments: { some: {} },
          } : {}),
          ...(filters.dateAfter || filters.dateBefore ? {
            createdAt: {
              ...(filters.dateAfter ? { gte: filters.dateAfter } : {}),
              ...(filters.dateBefore ? { lte: filters.dateBefore } : {}),
            },
          } : {}),
        },
      } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.mailboxMessage.findMany({
        where,
        // Metadata and a snippet, never the body — API §9 / AC-011. The
        // reading pane gets its content from `get()` below, which is a
        // detail-by-id read and permitted to return it.
        include: {
          message: { select: messageListSelect },
          labels: { include: { label: true }, orderBy: { label: { name: "asc" } } },
        },
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
      }),
      prisma.mailboxMessage.count({ where }),
    ]);
    const receipts = filters.folder === "SENT"
      ? await readReceiptsService.summaries(items.map((item) => item.messageId), context)
      : null;
    return {
      items: items.map((item) => ({
        ...item,
        ...(receipts ? { readReceipt: receipts.get(item.messageId) ?? null } : {}),
        labels: item.labels.map((entry) => entry.label),
        message: toListMessage(item.message, context.userId),
      })),
      pagination: { ...filters, total, totalPages: Math.ceil(total / filters.limit) },
    };
  }

  /**
   * Unread counts per folder for folder-rail badges. DRAFTS is excluded:
   * draft rows are never marked read, so counting them would show a
   * permanent phantom badge.
   */
  async unreadCounts(context: MailContext) {
    const mailbox = await this.mailbox(context);
    const now = new Date();
    const grouped = await prisma.mailboxMessage.groupBy({
      by: ["folder"],
      where: {
        tenantId: context.tenantId,
        mailboxId: mailbox.id,
        isRead: false,
        folder: { not: "DRAFTS" },
      },
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const row of grouped) counts[row.folder] = row._count._all;

    // The rail shows these three as plain totals, not unread counts — a
    // "Scheduled 1" badge means one send pending, not one unread send.
    const [snoozed, scheduled, drafts] = await Promise.all([
      prisma.mailboxMessage.count({
        where: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "INBOX", snoozedUntil: { gt: now } },
      }),
      prisma.mailboxMessage.count({
        where: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS", message: { status: "SCHEDULED" } },
      }),
      prisma.mailboxMessage.count({
        where: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS", message: { status: "DRAFT" } },
      }),
    ]);
    counts.SNOOZED = snoozed;
    counts.SCHEDULED = scheduled;
    counts.DRAFTS = drafts;

    return { counts };
  }

  /**
   * The other mailboxes this person can read — shared inboxes they are
   * assigned to and personal mailboxes delegated to them — with each one's
   * unread Inbox count, for the webmail's "Shared inboxes" section.
   *
   * Only mailboxes assigned to the workspace this session opened are listed,
   * the same rule list() and get() enforce when one is opened, so nothing
   * appears here that would then refuse to open.
   */
  async listSharedInboxes(context: MailContext) {
    const access = await prisma.mailboxAccess.findMany({
      where: {
        tenantId: context.tenantId,
        membershipId: context.membershipId,
        canRead: true,
        ...(context.workspace ? { mailbox: { workspaces: { has: context.workspace } } } : {}),
      },
      select: {
        canSend: true,
        canManage: true,
        mailbox: { select: { id: true, address: true, type: true } },
      },
      orderBy: { mailbox: { address: "asc" } },
    });
    if (access.length === 0) return { mailboxes: [] };
    const now = new Date();
    const unread = await prisma.mailboxMessage.groupBy({
      by: ["mailboxId"],
      where: {
        tenantId: context.tenantId,
        mailboxId: { in: access.map((row) => row.mailbox.id) },
        folder: "INBOX",
        isRead: false,
        OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
      },
      _count: { _all: true },
    });
    const unreadBy = new Map(unread.map((row) => [row.mailboxId, row._count._all]));
    return {
      mailboxes: access.map((row) => ({
        id: row.mailbox.id,
        address: row.mailbox.address,
        type: row.mailbox.type,
        // A personal mailbox here was delegated; a shared one is the team's.
        delegated: row.mailbox.type === "USER",
        canSend: row.canSend,
        canManage: row.canManage,
        unread: unreadBy.get(row.mailbox.id) ?? 0,
      })),
    };
  }

  /**
   * The caller's own mailbox, for the account menu and the storage meter.
   * Unlike admin reads elsewhere in this file, this never takes a mailboxId
   * — it is always "mine".
   */
  async getMyMailbox(context: MailContext) {
    const mailbox = await this.mailbox(context);
    return {
      address: mailbox.address,
      storageUsed: Number(mailbox.storageUsed),
      storageLimit: Number(mailbox.storageLimit),
      // So a member can be told that senders see when they read a message.
      readReceipts: await readReceiptsService.enabled(context.tenantId),
    };
  }

  /**
   * Snooze or unsnooze one message. Only valid from INBOX — snoozing a
   * message already in Sent, Trash or elsewhere isn't a concept the rail
   * exposes, so trying to is a 404 rather than a silent no-op.
   */
  async snooze(messageId: string, until: Date | null, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId, folder: "INBOX" },
      select: { id: true },
    });
    if (!item) throw new AppError("Message not found in Inbox", 404, ErrorCodes.NOT_FOUND);

    const updated = await prisma.mailboxMessage.update({
      where: { id: item.id },
      data: { snoozedUntil: until },
    });
    return { messageId, snoozedUntil: updated.snoozedUntil };
  }

  /**
   * Wakes every message whose snooze has expired: clears snoozedUntil and
   * marks it unread, so it reappears in INBOX exactly the way a fresh
   * message would. Called on an interval from server.ts, mirroring
   * processDueScheduled() below. Bulk updateMany rather than a per-row
   * loop — there's nothing row-specific to do, so one query is enough.
   */
  async processDueSnoozes() {
    // Sweeps every workspace, same as processDueScheduled above — it must
    // run outside a single tenant's RLS scope or the update silently
    // matches zero rows.
    return withCrossTenant(async () => {
      const result = await prisma.mailboxMessage.updateMany({
        where: { folder: "INBOX", snoozedUntil: { lte: new Date() } },
        data: { snoozedUntil: null, isRead: false },
      });
      return { woken: result.count };
    });
  }

  async get(messageId: string, context: MailContext, mailboxId?: string) {
    // list() already accepts a shared mailbox; without the same option here a
    // shared message could be listed and never opened.
    const mailbox = mailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, mailboxId, "canRead")
      : await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId },
      include: {
        message: { include: messageInclude },
        labels: { include: { label: true }, orderBy: { label: { name: "asc" } } },
      },
    });
    if (!item) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    return {
      ...item,
      labels: item.labels.map((entry) => entry.label),
      message: {
        ...item.message,
        recipients: item.message.authorUserId === context.userId
          ? item.message.recipients
          : item.message.recipients.filter((recipient) => recipient.type !== "BCC"),
      },
    };
  }

  async updateMailboxItem(messageId: string, input: UpdateMailboxItemInput, context: MailContext, mailboxId?: string) {
    // In a shared inbox, read and star are part of reading it; moving a
    // message out of the team's inbox changes it for everyone, so that needs
    // manage on the mailbox, not just read.
    const mailbox = mailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, mailboxId, input.folder ? "canManage" : "canRead")
      : await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId },
    });
    if (!item) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    if (input.folder === "INBOX" && !["INBOX", "ARCHIVE", "TRASH", "SPAM"].includes(item.folder)) {
      throw new AppError("Only archived, trashed or spam-folder inbox messages can be restored", 400, ErrorCodes.VALIDATION_ERROR);
    }
    if (input.folder === "ARCHIVE" && !["INBOX", "ARCHIVE"].includes(item.folder)) {
      throw new AppError("Only inbox messages can be archived", 400, ErrorCodes.VALIDATION_ERROR);
    }
    if (input.folder === "SPAM" && !["INBOX", "ARCHIVE"].includes(item.folder)) {
      throw new AppError("Only inbox or archived messages can be reported as spam", 400, ErrorCodes.VALIDATION_ERROR);
    }
    // Moving OUT of spam always goes through "folder: INBOX" above, which
    // already allows it — SPAM is in the restore-eligible set here too.
    const { updated, reads } = await prisma.$transaction(async (tx) => {
      const reads = input.isRead
        ? await readReceiptsService.recordFirstRead(tx, context, mailbox, [messageId])
        : [];
      const updated = await tx.mailboxMessage.update({
        where: { id: item.id, tenantId: context.tenantId },
        data: {
          isRead: input.isRead,
          isStarred: input.isStarred,
          folder: input.folder as MailFolder | undefined,
        },
      });
      await this.audit(tx, context, "MAILBOX_ITEM_UPDATED", messageId, {
        ...(input.isRead !== undefined ? { isRead: input.isRead } : {}),
        ...(input.isStarred !== undefined ? { isStarred: input.isStarred } : {}),
        ...(input.folder !== undefined ? { folder: input.folder } : {}),
      });
      return { updated, reads };
    });
    readReceiptsService.announce(context.tenantId, reads);
    return updated;
  }

  async bulkAction(input: BulkMailboxActionInput, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const items = await prisma.mailboxMessage.findMany({
      where: {
        tenantId: context.tenantId,
        mailboxId: mailbox.id,
        messageId: { in: input.messageIds },
      },
      select: { id: true, messageId: true, folder: true },
    });
    if (items.length !== input.messageIds.length) {
      throw new AppError("One or more messages were not found", 404, ErrorCodes.NOT_FOUND);
    }

    const invalid = items.some((item) => {
      if (input.action === "ARCHIVE") return item.folder !== "INBOX" && item.folder !== "ARCHIVE";
      if (input.action === "RESTORE") return item.folder !== "TRASH" && item.folder !== "ARCHIVE";
      if (input.action === "SPAM") return item.folder !== "INBOX" && item.folder !== "ARCHIVE";
      if (input.action === "NOT_SPAM") return item.folder !== "SPAM";
      return false;
    });
    if (invalid) {
      throw new AppError("Bulk action is not valid for one or more message folders", 400, ErrorCodes.VALIDATION_ERROR);
    }

    const data: Prisma.MailboxMessageUpdateManyMutationInput =
      input.action === "MARK_READ" ? { isRead: true }
        : input.action === "MARK_UNREAD" ? { isRead: false }
          : input.action === "STAR" ? { isStarred: true }
            : input.action === "UNSTAR" ? { isStarred: false }
              : input.action === "ARCHIVE" ? { folder: "ARCHIVE" }
                : input.action === "TRASH" ? { folder: "TRASH" }
                  : input.action === "SPAM" ? { folder: "SPAM" }
                    : input.action === "NOT_SPAM" ? { folder: "INBOX" }
                      : { folder: "INBOX" };

    const { result, reads } = await prisma.$transaction(async (tx) => {
      const reads = input.action === "MARK_READ"
        ? await readReceiptsService.recordFirstRead(tx, context, mailbox, input.messageIds)
        : [];
      const result = await tx.mailboxMessage.updateMany({
        where: {
          tenantId: context.tenantId,
          mailboxId: mailbox.id,
          messageId: { in: input.messageIds },
        },
        data,
      });
      await this.audit(tx, context, "MAILBOX_BULK_ACTION_COMPLETED", mailbox.id, {
        action: input.action,
        affectedCount: result.count,
        messageIds: input.messageIds,
      });
      return { result, reads };
    });
    readReceiptsService.announce(context.tenantId, reads);
    return { action: input.action, affectedCount: result.count };
  }

  async listLabels(context: MailContext) {
    const mailbox = await this.mailbox(context);
    return prisma.mailLabel.findMany({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      include: { _count: { select: { messages: true } } },
    });
  }

  async createLabel(input: CreateLabelInput, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const normalizedName = input.name.toLocaleLowerCase();
    try {
      return await prisma.$transaction(async (tx) => {
        const label = await tx.mailLabel.create({
          data: {
            tenantId: context.tenantId,
            mailboxId: mailbox.id,
            name: input.name,
            normalizedName,
            color: input.color,
          },
        });
        await this.audit(tx, context, "MAIL_LABEL_CREATED", label.id, { name: label.name });
        return label;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError("A label with this name already exists", 409, ErrorCodes.CONFLICT);
      }
      throw error;
    }
  }

  async updateLabel(labelId: string, input: UpdateLabelInput, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const label = await prisma.mailLabel.findFirst({
      where: { id: labelId, tenantId: context.tenantId, mailboxId: mailbox.id },
    });
    if (!label) throw new AppError("Label not found", 404, ErrorCodes.NOT_FOUND);
    try {
      return await prisma.$transaction(async (tx) => {
        const updated = await tx.mailLabel.update({
          where: { id: label.id, tenantId: context.tenantId },
          data: {
            name: input.name,
            normalizedName: input.name?.toLocaleLowerCase(),
            color: input.color,
          },
        });
        await this.audit(tx, context, "MAIL_LABEL_UPDATED", label.id);
        return updated;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError("A label with this name already exists", 409, ErrorCodes.CONFLICT);
      }
      throw error;
    }
  }

  async deleteLabel(labelId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const label = await prisma.mailLabel.findFirst({
      where: { id: labelId, tenantId: context.tenantId, mailboxId: mailbox.id },
    });
    if (!label) throw new AppError("Label not found", 404, ErrorCodes.NOT_FOUND);
    await prisma.$transaction(async (tx) => {
      await tx.mailLabel.delete({ where: { id: label.id, tenantId: context.tenantId } });
      await this.audit(tx, context, "MAIL_LABEL_DELETED", label.id, { name: label.name });
    });
    return { deleted: true };
  }

  async assignLabel(messageId: string, labelId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const [item, label] = await prisma.$transaction([
      prisma.mailboxMessage.findFirst({
        where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId },
        select: { id: true },
      }),
      prisma.mailLabel.findFirst({
        where: { id: labelId, tenantId: context.tenantId, mailboxId: mailbox.id },
        select: { id: true },
      }),
    ]);
    if (!item || !label) throw new AppError("Message or label not found", 404, ErrorCodes.NOT_FOUND);
    return prisma.$transaction(async (tx) => {
      await tx.mailboxMessageLabel.upsert({
        where: { mailboxMessageId_labelId: { mailboxMessageId: item.id, labelId: label.id } },
        create: { tenantId: context.tenantId, mailboxMessageId: item.id, labelId: label.id },
        update: {},
      });
      await this.audit(tx, context, "MAIL_LABEL_ASSIGNED", messageId, { labelId });
      return { assigned: true };
    });
  }

  async removeLabel(messageId: string, labelId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId },
      select: { id: true },
    });
    if (!item) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    const result = await prisma.$transaction(async (tx) => {
      const deleted = await tx.mailboxMessageLabel.deleteMany({
        where: {
          tenantId: context.tenantId,
          mailboxMessageId: item.id,
          labelId,
          label: { tenantId: context.tenantId, mailboxId: mailbox.id },
        },
      });
      if (deleted.count === 0) throw new AppError("Label assignment not found", 404, ErrorCodes.NOT_FOUND);
      await this.audit(tx, context, "MAIL_LABEL_REMOVED", messageId, { labelId });
      return deleted;
    });
    return { removed: result.count === 1 };
  }

  async permanentlyDelete(messageId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const item = await prisma.mailboxMessage.findFirst({
      where: { tenantId: context.tenantId, mailboxId: mailbox.id, messageId, folder: "TRASH" },
      select: { id: true },
    });
    if (!item) throw new AppError("Trashed message not found", 404, ErrorCodes.NOT_FOUND);

    await prisma.$transaction(async (tx) => {
      await tx.mailboxMessage.delete({ where: { id: item.id, tenantId: context.tenantId } });
      await this.purgeOrphanedDrafts(tx, context.tenantId, mailbox.id);
      await this.audit(tx, context, "MAIL_TRASH_MESSAGE_DELETED", messageId, { mailboxId: mailbox.id });
    });
    return { deleted: true };
  }

  async emptyTrash(context: MailContext) {
    const mailbox = await this.mailbox(context);
    const result = await prisma.$transaction(async (tx) => {
      const result = await tx.mailboxMessage.deleteMany({
        where: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "TRASH" },
      });
      await this.purgeOrphanedDrafts(tx, context.tenantId, mailbox.id);
      await this.audit(tx, context, "MAIL_TRASH_EMPTIED", mailbox.id, { deletedCount: result.count });
      return { deletedCount: result.count };
    });
    // Emptying Trash is the way to free space, so the meter has to follow it.
    await storageService.syncUsage(context);
    return result;
  }

  /**
   * After mailbox items are permanently removed, delete any draft/scheduled
   * email rows that no longer have a mailbox item anywhere, freeing their
   * storage and fixing thread counts. Received/sent mail rows are left intact
   * in case other mailboxes still reference them.
   */
  private async purgeOrphanedDrafts(tx: Prisma.TransactionClient, tenantId: string, mailboxId: string) {
    const orphans = await tx.emailMessage.findMany({
      where: {
        tenantId,
        status: { in: ["DRAFT", "SCHEDULED"] },
        mailboxItems: { none: { mailboxId } },
      },
      select: {
        id: true,
        threadId: true,
        attachments: { select: { sizeBytes: true } },
      },
    });
    if (orphans.length === 0) return;

    const attachmentBytes = orphans.reduce(
      (total, orphan) => total + orphan.attachments.reduce((sum, attachment) => sum + attachment.sizeBytes, 0),
      0
    );
    await tx.emailMessage.deleteMany({
      where: { tenantId, id: { in: orphans.map((orphan) => orphan.id) } },
    });
    if (attachmentBytes > 0) {
      await tx.mailbox.update({
        where: { id: mailboxId, tenantId },
        data: { storageUsed: { decrement: attachmentBytes } },
      });
    }
    const threadIds = new Set(orphans.map((orphan) => orphan.threadId).filter((value): value is string => Boolean(value)));
    for (const threadId of threadIds) {
      const remaining = await tx.emailMessage.count({ where: { tenantId, threadId } });
      if (remaining === 0) {
        await tx.messageThread.delete({ where: { id: threadId, tenantId } });
      } else {
        await tx.messageThread.update({
          where: { id: threadId, tenantId },
          data: { messageCount: remaining },
        });
      }
    }
  }

  async addAttachment(messageId: string, file: Express.Multer.File, context: MailContext) {
    // Storage is charged to the mailbox holding the draft, which for a
    // send-as draft is the shared one. Charging the author's quota for a team
    // attachment would bill the wrong mailbox and let a team route around its
    // own limit.
    const shared = await this.resolveDraftMailbox(messageId, context);
    const mailbox = shared ?? (await this.mailbox(context));
    const draft = await prisma.emailMessage.findFirst({
      where: {
        id: messageId,
        tenantId: context.tenantId,
        authorUserId: context.userId,
        status: "DRAFT",
        mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS" } },
      },
      select: { id: true },
    });
    if (!draft) throw new AppError("Draft not found", 404, ErrorCodes.NOT_FOUND);
    // Read separately rather than carried on the resolved mailbox: these are
    // BigInt columns, and the resolver's result is handed to callers that
    // serialise it.
    const quota = await prisma.mailbox.findUniqueOrThrow({
      where: { id: mailbox.id },
      select: { storageUsed: true, storageLimit: true },
    });
    if (quota.storageUsed + BigInt(file.size) > quota.storageLimit) {
      throw new AppError("Mailbox storage quota exceeded", 413, ErrorCodes.VALIDATION_ERROR, { reason: "MAILBOX_STORAGE_FULL" });
    }

    const storageKey = await attachmentStorage.save(file.buffer);
    try {
      return await prisma.$transaction(async (tx) => {
        const reserved = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          UPDATE "mailboxes"
          SET "storage_used" = "storage_used" + ${file.size},
              "updated_at" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
          WHERE "id" = ${mailbox.id}::uuid
            AND "tenant_id" = ${context.tenantId}::uuid
            AND "storage_used" + ${file.size} <= "storage_limit"
          RETURNING "id"
        `);
        if (reserved.length === 0) {
          throw new AppError("Mailbox storage quota exceeded", 413, ErrorCodes.VALIDATION_ERROR, { reason: "MAILBOX_STORAGE_FULL" });
        }
        const attachment = await tx.messageAttachment.create({
          data: {
            tenantId: context.tenantId,
            messageId,
            fileName: file.originalname.slice(0, 255),
            contentType: file.mimetype,
            sizeBytes: file.size,
            storageKey,
          },
          select: { id: true, fileName: true, contentType: true, sizeBytes: true, createdAt: true, scanStatus: true, threatCategory: true },
        });
        await this.audit(tx, context, "MAIL_ATTACHMENT_UPLOADED", attachment.id, {
          messageId,
          fileName: attachment.fileName,
          sizeBytes: attachment.sizeBytes,
        });
        return attachment;
      });
    } catch (error) {
      await attachmentStorage.delete(storageKey);
      throw error;
    }
  }

  async downloadAttachment(messageId: string, attachmentId: string, context: MailContext, mailboxId?: string) {
    // A shared inbox's attachments need read on that mailbox, as its messages do.
    const mailbox = mailboxId
      ? await sharedMailboxService.resolveAccessibleMailbox(context, mailboxId, "canRead")
      : await this.mailbox(context);
    const attachment = await prisma.messageAttachment.findFirst({
      where: {
        id: attachmentId,
        messageId,
        tenantId: context.tenantId,
        message: {
          tenantId: context.tenantId,
          mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id } },
        },
      },
      include: { message: { select: { authorUserId: true, quarantinedAt: true } } },
    });
    if (!attachment) throw new AppError("Attachment not found", 404, ErrorCodes.NOT_FOUND);
    // ATTACHMENT_BLOCKED only for a verdict on the file itself, so a client
    // can tell "this file is harmful" from "you may not open it".
    if (attachment.scanStatus === "BLOCKED") {
      throw new AppError("Attachment is blocked by security controls", 403, ErrorCodes.ATTACHMENT_BLOCKED, {
        ...(attachment.threatCategory ? { check: attachment.threatCategory } : {}),
      });
    }
    if (attachment.message.quarantinedAt && attachment.message.authorUserId !== context.userId) {
      throw new AppError("This message is quarantined: only its author can open its attachments", 403, ErrorCodes.FORBIDDEN);
    }
    const data = await attachmentStorage.read(attachment.storageKey);
    // An archive stored before archives were checked (or arriving by a path
    // that didn't check) is checked now, before its bytes go anywhere, and a
    // harmful one is blocked for good — the same verdict upload and inbound give.
    if (attachment.scanStatus !== "CLEAN" && opensAsZip(attachment.fileName, data) && !archivesPassed.has(attachment.id)) {
      const verdict = await inspectAttachment(attachment.fileName, data);
      if (!verdict.ok) {
        await prisma.messageAttachment.update({
          where: { id: attachment.id },
          data: { scanStatus: "BLOCKED", threatCategory: verdict.code },
        });
        throw new AppError("Attachment is blocked by security controls", 403, ErrorCodes.ATTACHMENT_BLOCKED, { check: verdict.code });
      }
      archivesPassed.add(attachment.id);
    }
    return { data, fileName: attachment.fileName, contentType: attachment.contentType };
  }

  async deleteAttachment(messageId: string, attachmentId: string, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const attachment = await prisma.messageAttachment.findFirst({
      where: {
        id: attachmentId,
        messageId,
        tenantId: context.tenantId,
        message: {
          tenantId: context.tenantId,
          authorUserId: context.userId,
          status: "DRAFT",
          mailboxItems: { some: { tenantId: context.tenantId, mailboxId: mailbox.id, folder: "DRAFTS" } },
        },
      },
    });
    if (!attachment) throw new AppError("Draft attachment not found", 404, ErrorCodes.NOT_FOUND);

    await prisma.$transaction(async (tx) => {
      await tx.messageAttachment.delete({ where: { id: attachment.id, tenantId: context.tenantId } });
      await tx.mailbox.update({
        where: { id: mailbox.id, tenantId: context.tenantId },
        data: { storageUsed: { decrement: attachment.sizeBytes } },
      });
      await this.audit(tx, context, "MAIL_ATTACHMENT_DELETED", attachment.id, { messageId });
    });
    await attachmentStorage.delete(attachment.storageKey);
    return { deleted: true };
  }

  // ─── Admin: List all tenant mailboxes ────────────────────────────────────────

  /**
   * The mailboxes this caller may compose from — their own, plus any shared
   * mailbox they hold `canSend` on.
   *
   * A member-level read, unlike the admin listings below: compose needs it to
   * offer a From picker, and it must not name shared mailboxes the caller
   * cannot actually send from, which would turn the picker into a directory of
   * the workspace's team addresses.
   */
  async listSendableMailboxes(context: MailContext) {
    const own = await this.mailbox(context);
    const shared = await prisma.mailboxAccess.findMany({
      where: {
        tenantId: context.tenantId,
        membershipId: context.membershipId,
        canSend: true,
        // A shared mailbox not assigned to this workspace cannot be sent from here.
        ...(context.workspace ? { mailbox: { workspaces: { has: context.workspace } } } : {}),
      },
      select: {
        mailbox: { select: { id: true, address: true, type: true, sendSuspendedAt: true } },
      },
      orderBy: { mailbox: { address: "asc" } },
    });

    // Suspended mailboxes are listed but flagged, so the reason a send is
    // refused is visible before it is attempted rather than the entry simply
    // being absent.
    return {
      mailboxes: [
        {
          id: own.id,
          address: own.address,
          type: own.type,
          shared: false,
          sendSuspended: own.sendSuspendedAt !== null,
        },
        ...shared.map((row) => ({
          id: row.mailbox.id,
          address: row.mailbox.address,
          type: row.mailbox.type,
          shared: true,
          sendSuspended: row.mailbox.sendSuspendedAt !== null,
        })),
      ],
    };
  }

  async listAllMailboxes(tenantId: string) {
    const mailboxes = await prisma.mailbox.findMany({
      where: { tenantId },
      include: {
        membership: {
          include: {
            user: { select: { id: true, displayName: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    // memberLoginKey is retired (the Member sign-in is one plain /login/member
    // for everyone); the column stays until a later migration drops it.
    return mailboxes.map(({ memberLoginKey: _retired, ...mb }) => ({
      ...mb,
      storageUsed: Number(mb.storageUsed),
      storageLimit: Number(mb.storageLimit),
      providerQuotaBytes: mb.providerQuotaBytes === null ? null : Number(mb.providerQuotaBytes),
    }));
  }

  // ─── Admin: Provision a mailbox for an existing member ──────────────────────

  /**
   * Provision a member's mailbox.
   *
   * The address is composed from a domain this workspace has verified, not
   * taken from whatever address the member happened to register with. That
   * was the old behaviour and it was wrong twice over: somebody who signed up
   * as dana@gmail.com got a "hosted mailbox" at dana@gmail.com, on a domain
   * the workspace does not own and can never publish SPF or DKIM for — so it
   * could never legitimately send. It also meant adding a custom domain had
   * no effect on the mailboxes created afterwards.
   *
   * The domain must be VERIFIED: ownership proven and MX pointing here, so
   * mail can actually arrive. Sending is a separate gate (`sendingEnabled`)
   * and deliberately later — a mailbox can receive while the workspace is
   * still working through SPF, DKIM and DMARC.
   *
   * `domainId` is optional only for callers that predate it, which fall back
   * to the old derivation. New callers pass one.
   */
  async adminCreateMailbox(
    tenantId: string,
    input:
      | string
      | {
          membershipId?: string;
          /**
           * Somebody who is not in the workspace yet. They are invited at
           * their own (personal) address and the mailbox is created on the
           * workspace domain at once, so it is waiting for them when they
           * accept — the admin never chooses or learns their password.
           */
          newMember?: { email: string; firstName?: string; lastName?: string };
          domainId?: string;
          localPart?: string;
          /** Workspaces the mailbox opens in; Member only when omitted. */
          workspaces?: MembershipRole[];
        },
    context: MailContext
  ) {
    const newMember = typeof input === "string" ? undefined : input.newMember;
    let membershipId = typeof input === "string" ? input : input.membershipId ?? "";
    const domainId = typeof input === "string" ? undefined : input.domainId;
    const requestedLocalPart = typeof input === "string" ? undefined : input.localPart;
    const workspaces = resolveWorkspaces(typeof input === "string" ? undefined : input.workspaces);

    // A new person's mailbox has to be on a workspace domain: without one the
    // address would be their personal email, which the workspace does not own.
    if (newMember && !domainId) {
      throw new AppError("Choose a domain for the new person's mailbox", 400, ErrorCodes.VALIDATION_ERROR, { parameter: "domainId" });
    }

    let ownEmail: string;
    if (newMember) {
      ownEmail = newMember.email.toLowerCase();
    } else {
      const membership = await prisma.tenantMembership.findFirst({
        where: { id: membershipId, tenantId },
        include: { user: { select: { id: true, email: true, status: true } }, mailbox: { select: { address: true } } },
      });
      // The same rule the candidate list applies, so the server never accepts
      // somebody the picker would not have offered — a stale screen, or two
      // admins at once, cannot provision a mailbox for a removed member.
      const ineligible = membership ? mailboxIneligibility(membership) : "NOT_A_MEMBER";
      if (ineligible) throw ineligibleError(ineligible, membership?.user.email, membership?.mailbox?.address);
      ownEmail = membership!.user.email;
    }

    // Enforce the tenant-level mailbox limit before provisioning a new mailbox.
    await billingService.assertMailboxWithinLimit(tenantId);

    // ── Domain readiness check ──────────────────────────────────────────
    let address = ownEmail.toLowerCase();
    let resolvedDomainId: string | null = null;

    if (domainId) {
      const domain = await prisma.mailDomain.findFirst({
        where: { id: domainId, tenantId },
        select: { id: true, domainName: true, verificationStatus: true },
      });
      // Scoped to the tenant, so a domain id belonging to another workspace
      // reads as absent rather than as a permission error.
      if (!domain) throw new AppError("Domain not found", 404, ErrorCodes.NOT_FOUND);
      if (domain.verificationStatus !== "VERIFIED") {
        throw new AppError(
          `${domain.domainName} is not verified yet. Finish its DNS checks before creating mailboxes on it.`,
          409,
          ErrorCodes.CONFLICT,
          { reason: "DOMAIN_NOT_VERIFIED", domainName: domain.domainName }
        );
      }

      // Defaults to the local part they already use, which is what somebody
      // expects when they invite dana@old-company.com and pick acme.com.
      let localPart = (requestedLocalPart ?? ownEmail.split("@")[0] ?? "")
        .trim()
        .toLowerCase();
      // People type the whole address. On this domain that is unambiguous;
      // on any other it is a mistake worth naming rather than a bad character.
      const at = localPart.indexOf("@");
      if (at >= 0) {
        if (localPart.slice(at + 1) !== domain.domainName.toLowerCase()) {
          throw new AppError(
            `Enter only the part before the @ — the domain is ${domain.domainName}`,
            422,
            ErrorCodes.VALIDATION_ERROR,
            { parameter: "localPart" }
          );
        }
        localPart = localPart.slice(0, at);
      }
      if (!/^[a-z0-9._%+-]{1,64}$/.test(localPart)) {
        throw new AppError(
          "That mailbox name contains characters an address cannot carry",
          422,
          ErrorCodes.VALIDATION_ERROR,
          { parameter: "localPart" }
        );
      }

      address = `${localPart}@${domain.domainName.toLowerCase()}`;
      resolvedDomainId = domain.id;

      const clash = await prisma.mailbox.findFirst({
        where: { tenantId, address },
        select: { id: true },
      });
      if (clash) {
        throw new AppError(
          `${address} already exists in this workspace`,
          409,
          ErrorCodes.CONFLICT,
          { reason: "ADDRESS_TAKEN" }
        );
      }
    }

    // Invited only now, once the address is known to be free: refusing after
    // the invitation went out would leave a stranger with an email for a
    // mailbox that does not exist.
    if (newMember) {
      const invited = await membershipService.createInvitation(
        { email: ownEmail, role: "MEMBER", firstName: newMember.firstName, lastName: newMember.lastName },
        { tenantId, userId: context.userId, role: context.role, requestId: context.requestId, ipAddress: context.ipAddress, userAgent: context.userAgent }
      ).catch((error: unknown) => {
        if (error instanceof AppError && error.message === "User already belongs to this tenant") {
          throw new AppError(`${ownEmail} is already a member of this workspace. Choose them from the member list instead.`, 409, ErrorCodes.CONFLICT, { reason: "ALREADY_A_MEMBER" });
        }
        throw error;
      });
      membershipId = invited.membership.id;
      // A re-invitation reuses an earlier membership, which may already hold one.
      if (await prisma.mailbox.findFirst({ where: { tenantId, membershipId }, select: { id: true } })) {
        throw new AppError("Mailbox already exists for this member", 409, ErrorCodes.CONFLICT, { reason: "HAS_MAILBOX" });
      }
    }

    // The checks above read, then this writes; two admins acting at once can
    // both pass them. The unique constraints (one mailbox per member, one
    // address per workspace) decide the race — the loser gets a sentence.
    const mailbox = await prisma.mailbox.create({
      data: {
        tenantId,
        membershipId,
        domainId: resolvedDomainId,
        address,
        workspaces,
      },
      include: {
        membership: {
          include: {
            user: { select: { id: true, displayName: true, email: true } },
          },
        },
      },
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = String(error.meta?.target ?? "");
        throw target.includes("address")
          ? new AppError(`${address} was just taken in this workspace`, 409, ErrorCodes.CONFLICT, { reason: "ADDRESS_TAKEN" })
          : new AppError("This member was just given a mailbox by someone else", 409, ErrorCodes.CONFLICT, { reason: "HAS_MAILBOX" });
      }
      throw error;
    });

    await auditService.record({
      tenantId,
      actorUserId: context.userId,
      eventType: "MAILBOX_CREATED",
      targetType: "Mailbox",
      targetId: mailbox.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { address: mailbox.address, membershipId, workspaces },
    });

    return {
      ...mailbox,
      storageUsed: Number(mailbox.storageUsed),
      storageLimit: Number(mailbox.storageLimit),
      providerQuotaBytes: mailbox.providerQuotaBytes === null ? null : Number(mailbox.providerQuotaBytes),
    };
  }

  // ─── Admin: Who can be given a mailbox ──────────────────────────────────────

  /**
   * Every current member of the workspace, each marked with whether a
   * personal mailbox can be created for them right now — and why not.
   *
   * Read straight from the database on every call rather than assembled in
   * the browser from two cached lists (members, mailboxes), which is how the
   * picker kept offering people removed or provisioned in another tab.
   * Ineligible members are returned too, so the screen can say "already has
   * vivek@acme.com" when someone types their address as a new person.
   */
  async adminMailboxCandidates(tenantId: string) {
    const members = await prisma.tenantMembership.findMany({
      where: { tenantId, status: { in: ["ACTIVE", "INVITED", "SUSPENDED"] }, role: { not: "SUPPORT" } },
      select: {
        id: true,
        role: true,
        status: true,
        user: { select: { email: true, displayName: true, status: true } },
        mailbox: { select: { id: true, address: true } },
      },
      orderBy: [{ user: { displayName: "asc" } }, { user: { email: "asc" } }],
    });
    return members.map((member) => {
      const reason = mailboxIneligibility(member);
      return {
        membershipId: member.id,
        email: member.user.email,
        displayName: member.user.displayName,
        role: member.role,
        membershipStatus: member.status,
        accountStatus: member.user.status,
        mailbox: member.mailbox,
        eligible: reason === null,
        reason,
      };
    });
  }

  // ─── Admin: Update mailbox attributes ───────────────────────────────────────

  /**
   * Adjusts quota and warm-up cap. Emits before/after values because Audit
   * §6.2 requires them for material configuration changes — a quota cut that
   * starts bouncing mail is only diagnosable if the prior value is on record.
   */
  async adminUpdateMailbox(
    tenantId: string,
    mailboxId: string,
    input: { storageLimit?: number; customWarmupCap?: number | null; aiEnabled?: boolean },
    context: MailContext
  ) {
    const existing = await prisma.mailbox.findFirst({
      where: { id: mailboxId, tenantId },
      select: {
        id: true, address: true, storageLimit: true, customWarmupCap: true,
        storageUsed: true, aiEnabled: true,
      },
    });
    if (!existing) throw new AppError("Mailbox not found", 404, ErrorCodes.NOT_FOUND);

    // Refuse a quota below what the mailbox already holds. Accepting it would
    // leave the mailbox instantly over limit with no way for the user to act.
    if (input.storageLimit !== undefined && BigInt(input.storageLimit) < existing.storageUsed) {
      throw new AppError(
        `Quota cannot be below current usage (${existing.storageUsed} bytes)`,
        409,
        ErrorCodes.CONFLICT
      );
    }

    const mailbox = await prisma.mailbox.update({
      where: { id: mailboxId },
      data: {
        ...(input.storageLimit !== undefined ? { storageLimit: BigInt(input.storageLimit) } : {}),
        ...(input.customWarmupCap !== undefined ? { customWarmupCap: input.customWarmupCap } : {}),
        ...(input.aiEnabled !== undefined ? { aiEnabled: input.aiEnabled } : {}),
      },
      include: {
        membership: {
          include: { user: { select: { id: true, displayName: true, email: true } } },
        },
      },
    });

    await auditService.record({
      tenantId,
      actorUserId: context.userId,
      eventType: "MAILBOX_SETTINGS_UPDATED",
      targetType: "Mailbox",
      targetId: mailbox.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: {
        address: mailbox.address,
        before: {
          storageLimit: Number(existing.storageLimit),
          customWarmupCap: existing.customWarmupCap,
          aiEnabled: existing.aiEnabled,
        },
        after: {
          storageLimit: Number(mailbox.storageLimit),
          customWarmupCap: mailbox.customWarmupCap,
          aiEnabled: mailbox.aiEnabled,
        },
      },
    });

    return {
      ...mailbox,
      storageUsed: Number(mailbox.storageUsed),
      storageLimit: Number(mailbox.storageLimit),
      providerQuotaBytes: mailbox.providerQuotaBytes === null ? null : Number(mailbox.providerQuotaBytes),
    };
  }

  // ─── Admin: Delete a mailbox ────────────────────────────────────────────────

  async adminDeleteMailbox(tenantId: string, mailboxId: string, context: MailContext) {
    const mailbox = await prisma.mailbox.findFirst({
      where: { id: mailboxId, tenantId },
      select: { id: true, address: true, provider: true },
    });
    if (!mailbox) throw new AppError("Mailbox not found", 404, ErrorCodes.NOT_FOUND);

    // A mailbox with an account on the mail host is not deleted here: the row
    // stays until the host confirms the account is gone, so a failure leaves a
    // visible, retryable deletion rather than an orphaned account. It returns
    // not-yet-deleted; the worker finishes it. A mailbox that was never hosted
    // takes the path below, exactly as before.
    if (mailbox.provider) {
      const requested = await mailboxCleanupService.requestDeletion(mailboxId, context);
      if (requested) return requested;
    }

    // This used to refuse any mailbox holding mail, which is every mailbox
    // anybody has used — so Delete could never succeed. Deleting a mailbox
    // deletes its mail, which is what the confirmation says and why the
    // action is step-up.
    //
    // A message is a row shared by every mailbox it reached; this mailbox
    // holds a copy (mailbox_messages). The copies go with the mailbox (the
    // relation cascades). The message itself goes only when no other
    // mailbox still holds it — mail a colleague also received stays theirs.
    const removed = await prisma.$transaction(async (tx) => {
      const copies = await tx.mailboxMessage.findMany({
        where: { mailboxId, tenantId },
        select: { messageId: true },
      });
      const messageIds = [...new Set(copies.map((copy) => copy.messageId))];

      const deleted = await tx.mailbox.delete({ where: { id: mailboxId, tenantId }, select: { membershipId: true } });
      // A setup link still waiting to be used goes with the mailbox it was
      // for; otherwise it would make a member with no mailbox, or hand a
      // recreated address to whoever held the old link.
      if (deleted.membershipId) await membershipService.revokePendingInvitation(tx, tenantId, deleted.membershipId);

      const orphaned = messageIds.length
        ? await tx.emailMessage.findMany({
            where: { tenantId, id: { in: messageIds }, mailboxItems: { none: {} } },
            select: { id: true, attachments: { select: { storageKey: true } } },
          })
        : [];
      if (orphaned.length) {
        await tx.emailMessage.deleteMany({ where: { tenantId, id: { in: orphaned.map((message) => message.id) } } });
      }

      await auditService.record({
        tenantId,
        actorUserId: context.userId,
        actorType: "ADMIN",
        eventType: "MAILBOX_DELETED",
        targetType: "Mailbox",
        targetId: mailboxId,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { address: mailbox.address, copiesRemoved: copies.length, messagesDeleted: orphaned.length },
      }, tx);

      return {
        copies: copies.length,
        messages: orphaned.length,
        storageKeys: orphaned.flatMap((message) => message.attachments.map((attachment) => attachment.storageKey)),
      };
    });

    // Files outside the database, after the rows are gone for certain. A
    // file that fails to delete is unreachable either way.
    await Promise.allSettled(removed.storageKeys.map((key) => attachmentStorage.delete(key)));

    return { deleted: true, address: mailbox.address, copiesRemoved: removed.copies, messagesDeleted: removed.messages };
  }

  private async audit(
    tx: Prisma.TransactionClient,
    context: MailContext,
    eventType: string,
    targetId: string,
    metadata?: Prisma.InputJsonValue
  ) {
    await auditService.record({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      eventType,
      targetType: "EmailMessage",
      targetId,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata,
    }, tx);
  }

  // ─── Add these methods to MailService class in mail.service.ts ───────────────

  async getSignature(context: MailContext) {
    const mailbox = await this.mailbox(context);
    return { signature: mailbox.signature ?? null };
  }

  async updateSignature(signature: string | null, context: MailContext) {
    const mailbox = await this.mailbox(context);
    const updated = await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { signature },
      select: { id: true, signature: true },
    });
    await auditService.record({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      eventType: "MAILBOX_SIGNATURE_UPDATED",
      targetType: "Mailbox",
      targetId: mailbox.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return { signature: updated.signature ?? null };
  }
}

export const mailService = new MailService();
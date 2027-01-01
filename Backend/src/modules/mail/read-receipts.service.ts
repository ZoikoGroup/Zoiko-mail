import type { MessageStatus, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { sseManager } from "../../common/sse/sse.manager.js";

/**
 * Read receipts between colleagues: the first time each of them read a
 * message, shown to the person who sent it and to nobody else.
 *
 * Off unless the workspace turns it on, and nothing is recorded while it is
 * off. "Read" is the mailbox's own read mark, so it also covers marking a
 * message read without opening it.
 */

interface ReaderContext {
  tenantId: string;
  userId: string;
  membershipId: string;
}

/**
 * Messages sent from here. Mail from outside is RECEIVED, and is stored once
 * for all the colleagues it reached with one of them as its author — who must
 * not learn when the others read it.
 */
const SENT_FROM_HERE: MessageStatus[] = ["SENT", "SENDING", "FAILED"];

export interface FirstRead {
  messageId: string;
  authorUserId: string;
}

export interface ReadSummary {
  /** Colleagues it was delivered to, the sender not counted. */
  colleagues: number;
  read: number;
  lastReadAt: Date | null;
}

export class ReadReceiptsService {
  async enabled(tenantId: string, tx: Prisma.TransactionClient = prisma): Promise<boolean> {
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    const settings = (tenant?.settings ?? {}) as { general?: { readReceipts?: unknown } };
    return settings.general?.readReceipts === true;
  }

  /**
   * Note the first read of these messages, in the transaction that is about to
   * mark them read, and before it does: one already read is left alone, or a
   * receipt would carry today's time for a message read long ago.
   *
   * The caller's own mailbox only. In a shared one the read mark is the team's,
   * and says nothing about who read it.
   */
  async recordFirstRead(
    tx: Prisma.TransactionClient,
    context: ReaderContext,
    mailbox: { id: string; membershipId: string | null },
    messageIds: string[]
  ): Promise<FirstRead[]> {
    if (mailbox.membershipId !== context.membershipId) return [];
    if (!(await this.enabled(context.tenantId, tx))) return [];
    const unread = await tx.mailboxMessage.findMany({
      where: {
        tenantId: context.tenantId,
        mailboxId: mailbox.id,
        messageId: { in: messageIds },
        isRead: false,
        firstReadAt: null,
        message: { status: { in: SENT_FROM_HERE }, authorUserId: { not: context.userId } },
      },
      select: { id: true, messageId: true, message: { select: { authorUserId: true } } },
    });
    if (unread.length === 0) return [];
    await tx.mailboxMessage.updateMany({
      where: { tenantId: context.tenantId, id: { in: unread.map((item) => item.id) }, firstReadAt: null },
      data: { firstReadAt: new Date() },
    });
    return unread.map((item) => ({ messageId: item.messageId, authorUserId: item.message.authorUserId }));
  }

  /** Refresh the senders' open screens. Call once the read is committed. */
  announce(tenantId: string, reads: FirstRead[]): void {
    for (const { messageId, authorUserId } of reads) {
      sseManager.sendToUser(authorUserId, { type: "MAIL_READ", tenantId, userId: authorUserId, payload: { messageId } });
    }
  }

  /** Who among the sender's colleagues has read one message. Its author only. */
  async forMessage(messageId: string, context: ReaderContext) {
    const message = await prisma.emailMessage.findFirst({
      where: { id: messageId, tenantId: context.tenantId, authorUserId: context.userId, status: { in: SENT_FROM_HERE } },
      select: { id: true },
    });
    if (!message) throw new AppError("Message not found", 404, ErrorCodes.NOT_FOUND);
    if (!(await this.enabled(context.tenantId))) return { enabled: false, readers: [] };
    const readers = await this.readers([messageId], context);
    return {
      enabled: true,
      readers: readers.map(({ name, email, readAt }) => ({ name, email, readAt })),
    };
  }

  /** The same, counted, for a page of the sender's Sent folder. */
  async summaries(messageIds: string[], context: ReaderContext): Promise<Map<string, ReadSummary>> {
    const summaries = new Map<string, ReadSummary>();
    if (messageIds.length === 0 || !(await this.enabled(context.tenantId))) return summaries;
    for (const { messageId, readAt } of await this.readers(messageIds, context)) {
      const summary = summaries.get(messageId) ?? { colleagues: 0, read: 0, lastReadAt: null };
      summary.colleagues += 1;
      if (readAt) {
        summary.read += 1;
        if (!summary.lastReadAt || readAt > summary.lastReadAt) summary.lastReadAt = readAt;
      }
      summaries.set(messageId, summary);
    }
    return summaries;
  }

  /**
   * One row per colleague per message, however many of their addresses it was
   * sent to. `readAt` is null when no read was recorded, which is not the same
   * as unread: they may have read it while receipts were off, or deleted it.
   */
  private async readers(messageIds: string[], context: ReaderContext) {
    const recipients = await prisma.messageRecipient.findMany({
      where: {
        tenantId: context.tenantId,
        messageId: { in: messageIds },
        AND: [{ recipientMembershipId: { not: null } }, { recipientMembershipId: { not: context.membershipId } }],
        message: { authorUserId: context.userId, status: { in: SENT_FROM_HERE } },
      },
      select: {
        messageId: true,
        email: true,
        recipientMembershipId: true,
        recipientMembership: { select: { user: { select: { displayName: true } } } },
      },
      orderBy: [{ type: "asc" }, { email: "asc" }],
    });
    if (recipients.length === 0) return [];
    const key = (messageId: string, membershipId: string) => `${messageId}:${membershipId}`;
    const reads = await prisma.mailboxMessage.findMany({
      where: {
        tenantId: context.tenantId,
        messageId: { in: messageIds },
        firstReadAt: { not: null },
        mailbox: { membershipId: { in: recipients.map((recipient) => recipient.recipientMembershipId!) } },
      },
      select: { messageId: true, firstReadAt: true, mailbox: { select: { membershipId: true } } },
    });
    const readAt = new Map(reads.map((read) => [key(read.messageId, read.mailbox.membershipId!), read.firstReadAt]));
    const people = new Map<string, { messageId: string; name: string | null; email: string; readAt: Date | null }>();
    for (const recipient of recipients) {
      const id = key(recipient.messageId, recipient.recipientMembershipId!);
      if (people.has(id)) continue;
      people.set(id, {
        messageId: recipient.messageId,
        name: recipient.recipientMembership?.user.displayName?.trim() || null,
        email: recipient.email,
        readAt: readAt.get(id) ?? null,
      });
    }
    return [...people.values()];
  }
}

export const readReceiptsService = new ReadReceiptsService();

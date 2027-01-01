import { createHash } from "node:crypto";
import { Prisma, type SuppressionReason } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { withCrossTenant } from "../../config/tenantScope.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { auditService } from "../audit/audit.service.js";

export function recipientHash(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

const DAY_MS = 86_400_000;

/**
 * What each warm-up stage asks for before the next: 10 → 25 → 50 → 100 outside
 * recipients a day, in ten days at the least. `minSent` is one full day's
 * allowance, sent at any time during the stage: a mailbox that has sent nothing
 * has no bounces either, and has shown receiving servers nothing to trust.
 */
const WARMUP_STEPS = [
  { days: 2, minSent: 10 },
  { days: 3, minSent: 25 },
  { days: 5, minSent: 50 },
] as const;
const MAX_BOUNCE_RATE = 0.02;
const MAX_COMPLAINT_RATE = 0.0005;
const PROMOTION_BATCH = 200;

interface WarmupProgress {
  warmupStage: number;
  warmupStageStartedAt: Date;
  sendSuspendedAt: Date | null;
  /** Counted since the stage began. */
  externalSentCount: number;
  bounceCount: number;
  complaintCount: number;
}

function readyForNextStage(mailbox: WarmupProgress, now: Date): boolean {
  const step = WARMUP_STEPS[mailbox.warmupStage];
  return step !== undefined
    && mailbox.sendSuspendedAt === null
    && now.getTime() - mailbox.warmupStageStartedAt.getTime() >= step.days * DAY_MS
    && mailbox.externalSentCount >= step.minSent
    && mailbox.bounceCount / mailbox.externalSentCount <= MAX_BOUNCE_RATE
    && mailbox.complaintCount / mailbox.externalSentCount <= MAX_COMPLAINT_RATE;
}

export class DeliveryProtectionService {
  async assertRecipientsAllowed(tenantId: string, emails: string[]) {
    const hashes = emails.map(recipientHash);
    const suppressed = await prisma.suppressionEntry.findFirst({
      where: { tenantId, emailHash: { in: hashes }, active: true },
      select: { reason: true },
    });
    if (suppressed) {
      throw new AppError(
        `Recipient is suppressed (${suppressed.reason})`,
        409,
        ErrorCodes.CONFLICT
      );
    }
  }

  /** Which of these addresses are on the suppression list; one is enough to refuse a send. */
  async suppressedAmong(tenantId: string, emails: string[]): Promise<Set<string>> {
    if (emails.length === 0) return new Set();
    const byHash = new Map(emails.map((email) => [recipientHash(email), email]));
    const entries = await prisma.suppressionEntry.findMany({
      where: { tenantId, emailHash: { in: [...byHash.keys()] }, active: true },
      select: { emailHash: true },
    });
    return new Set(entries.map((entry) => byHash.get(entry.emailHash)!));
  }

  /**
   * How many more people a mailbox may write to: outside the workspace today
   * (reserveWarmup's cap), and in all within the current send window. A read
   * only; nothing is reserved.
   */
  async sendingAllowance(tenantId: string, mailboxId: string) {
    const [status, window] = await Promise.all([
      this.warmupStatus(tenantId, mailboxId),
      prisma.mailbox.findFirstOrThrow({
        where: { id: mailboxId, tenantId },
        select: { sendRecipientCount: true, sendWindowStartedAt: true },
      }),
    ]);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const usedToday = status.warmupDailyStartedAt < today ? 0 : status.warmupDailyCount;
    const windowOver = window.sendWindowStartedAt.getTime() <= Date.now() - env.MAIL_SEND_WINDOW_MS;
    const usedInWindow = windowOver ? 0 : window.sendRecipientCount;
    return {
      externalToday: Math.max(0, status.dailyCap - usedToday),
      thisWindow: Math.max(0, env.MAIL_MAX_RECIPIENTS_PER_WINDOW - usedInWindow),
    };
  }

  async reserveWarmup(mailboxId: string, tenantId: string, externalRecipients: number) {
    if (externalRecipients === 0) return true;
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE "mailboxes"
      SET "warmup_daily_count" = CASE
            WHEN "warmup_daily_started_at" < date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            THEN ${externalRecipients}
            ELSE "warmup_daily_count" + ${externalRecipients}
          END,
          "warmup_daily_started_at" = CASE
            WHEN "warmup_daily_started_at" < date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            THEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            ELSE "warmup_daily_started_at"
          END,
          "external_sent_count" = "external_sent_count" + ${externalRecipients},
          "updated_at" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      WHERE "id"=${mailboxId}::uuid AND "tenant_id"=${tenantId}::uuid
        AND "send_suspended_at" IS NULL
        AND (
          CASE
            WHEN "warmup_daily_started_at" < date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
            THEN ${externalRecipients}
            ELSE "warmup_daily_count" + ${externalRecipients}
          END
        ) <= CASE "warmup_stage"
          WHEN 0 THEN 10 WHEN 1 THEN 25 WHEN 2 THEN 50 WHEN 3 THEN 100
          ELSE COALESCE("custom_warmup_cap", 100)
        END
      RETURNING "id"
    `);
    return rows.length === 1;
  }

  listSuppressions(tenantId: string) {
    return prisma.suppressionEntry.findMany({
      where: { tenantId, active: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
  }

  async suppress(tenantId: string, email: string, reason: SuppressionReason, userId: string) {
    const entry = await prisma.suppressionEntry.upsert({
      where: { tenantId_emailHash: { tenantId, emailHash: recipientHash(email) } },
      create: { tenantId, emailHash: recipientHash(email), reason },
      update: { active: true, reason },
    });
    await auditService.record({
      tenantId, actorUserId: userId, eventType: "RECIPIENT_SUPPRESSED",
      targetType: "SuppressionEntry", targetId: entry.id, metadata: { reason },
    });
    return entry;
  }

  async unsuppress(tenantId: string, id: string, userId: string) {
    const entry = await prisma.suppressionEntry.findFirst({ where: { id, tenantId, active: true } });
    if (!entry) throw new AppError("Suppression entry not found", 404, ErrorCodes.NOT_FOUND);
    const updated = await prisma.suppressionEntry.update({ where: { id }, data: { active: false } });
    await auditService.record({
      tenantId, actorUserId: userId, eventType: "RECIPIENT_UNSUPPRESSED",
      targetType: "SuppressionEntry", targetId: id,
    });
    return updated;
  }

  async warmupStatus(tenantId: string, mailboxId: string) {
    const mailbox = await prisma.mailbox.findFirst({
      where: { id: mailboxId, tenantId },
      select: {
        id: true, address: true, warmupStage: true, warmupStageStartedAt: true,
        warmupDailyCount: true, warmupDailyStartedAt: true, customWarmupCap: true,
        externalSentCount: true, bounceCount: true, complaintCount: true,
        sendSuspendedAt: true, sendSuspensionReason: true,
      },
    });
    if (!mailbox) throw new AppError("Mailbox not found", 404, ErrorCodes.NOT_FOUND);
    const cap = [10, 25, 50, 100][mailbox.warmupStage] ?? mailbox.customWarmupCap ?? 100;
    const bounceRate = mailbox.externalSentCount ? mailbox.bounceCount / mailbox.externalSentCount : 0;
    const complaintRate = mailbox.externalSentCount ? mailbox.complaintCount / mailbox.externalSentCount : 0;
    return { ...mailbox, dailyCap: cap, bounceRate, complaintRate };
  }

  /** Move a mailbox up one stage now, on an administrator's request. */
  async evaluateWarmup(tenantId: string, mailboxId: string, userId: string) {
    const status = await this.warmupStatus(tenantId, mailboxId);
    if (status.warmupStage >= WARMUP_STEPS.length) {
      throw new AppError("Further warm-up promotion requires operations approval", 409, ErrorCodes.CONFLICT);
    }
    if (!readyForNextStage(status, new Date()) || !(await this.promote({ ...status, tenantId }, userId))) {
      throw new AppError("Mailbox has not met warm-up promotion conditions", 409, ErrorCodes.CONFLICT);
    }
    const { dailyCap: _cap, bounceRate: _bounces, complaintRate: _complaints, ...updated } =
      await this.warmupStatus(tenantId, mailboxId);
    return updated;
  }

  /**
   * Move up every mailbox, in every workspace, that has earned its next stage.
   * One stage at most per mailbox per run: moving up restarts its waiting time.
   */
  async promoteWarmedUp(now = new Date()) {
    return withCrossTenant(async () => {
      let promoted = 0;
      let failed = 0;
      let after: string | undefined;
      for (;;) {
        const batch = await prisma.mailbox.findMany({
          where: {
            sendSuspendedAt: null,
            OR: WARMUP_STEPS.map((step, stage) => ({
              warmupStage: stage,
              warmupStageStartedAt: { lte: new Date(now.getTime() - step.days * DAY_MS) },
              externalSentCount: { gte: step.minSent },
            })),
            ...(after ? { id: { gt: after } } : {}),
          },
          select: {
            id: true, tenantId: true, warmupStage: true, warmupStageStartedAt: true, sendSuspendedAt: true,
            externalSentCount: true, bounceCount: true, complaintCount: true,
          },
          orderBy: { id: "asc" },
          take: PROMOTION_BATCH,
        });
        for (const mailbox of batch) {
          if (!readyForNextStage(mailbox, now)) continue;
          try {
            if (await this.promote(mailbox, null, now)) promoted += 1;
          } catch (error) {
            // One mailbox's failure must not hold back the rest; it is tried again next run.
            failed += 1;
            logger.warn({ err: error, mailboxId: mailbox.id }, "Could not promote a mailbox's warm-up stage");
          }
        }
        if (batch.length < PROMOTION_BATCH) return { promoted, failed };
        after = batch[batch.length - 1]!.id;
      }
    });
  }

  /**
   * The promotion and its audit entry, together. False when the mailbox changed
   * since it was read: moved up by someone else, suspended, or a new bounce or
   * complaint that the decision did not take into account.
   */
  private async promote(mailbox: WarmupProgress & { id: string; tenantId: string }, userId: string | null, now = new Date()) {
    return prisma.$transaction(async (tx) => {
      const { count } = await tx.mailbox.updateMany({
        where: {
          id: mailbox.id, tenantId: mailbox.tenantId, sendSuspendedAt: null,
          warmupStage: mailbox.warmupStage, bounceCount: mailbox.bounceCount, complaintCount: mailbox.complaintCount,
        },
        data: {
          warmupStage: { increment: 1 }, warmupStageStartedAt: now,
          externalSentCount: 0, bounceCount: 0, complaintCount: 0,
        },
      });
      if (count === 0) return false;
      await auditService.record({
        tenantId: mailbox.tenantId, actorUserId: userId, eventType: "MAILBOX_WARMUP_PROMOTED",
        targetType: "Mailbox", targetId: mailbox.id,
        metadata: {
          fromStage: mailbox.warmupStage, toStage: mailbox.warmupStage + 1,
          externalSent: mailbox.externalSentCount, automatic: userId === null,
        },
      }, tx);
      return true;
    });
  }

  async processProviderSignal(
    tx: Prisma.TransactionClient,
    event: {
      id: string; tenantId: string; eventType: string;
      normalizedResourceType: string | null; normalizedResourceId: string | null;
      providerEventId: string | null; provider: string;
    }
  ) {
    const type = event.eventType.toUpperCase();
    if (["BOUNCED", "COMPLAINED", "ACCEPTED", "DELIVERED", "DEFERRED", "REJECTED", "BLOCKED", "SUPPRESSED", "RATE_LIMITED", "PROVIDER_ERROR"].includes(type)) {
      if (event.normalizedResourceType !== "RECIPIENT" || !event.normalizedResourceId) {
        throw new Error("DELIVERY_RESOURCE_INVALID");
      }
      const recipient = await tx.messageRecipient.findFirst({
        where: { id: event.normalizedResourceId, tenantId: event.tenantId },
        include: { message: { select: { id: true, authorUserId: true, sentAsMailboxId: true } } },
      });
      if (!recipient) throw new Error("DELIVERY_RECIPIENT_NOT_FOUND");
      const deliveryType = type as "BOUNCED" | "COMPLAINED" | "ACCEPTED" | "DELIVERED" | "DEFERRED" | "REJECTED" | "BLOCKED" | "SUPPRESSED" | "RATE_LIMITED" | "PROVIDER_ERROR";
      await tx.deliveryEvent.create({
        data: {
          tenantId: event.tenantId, messageId: recipient.messageId, recipientId: recipient.id,
          type: deliveryType, providerEventId: event.providerEventId,
          metadata: { provider: event.provider },
        },
      });
      await tx.messageRecipient.update({
        where: { id: recipient.id },
        data: { deliveryStatus: ["ACCEPTED", "DEFERRED"].includes(type) ? "QUEUED" : type === "DELIVERED" ? "DELIVERED" : "FAILED" },
      });
      if (type === "BOUNCED" || type === "COMPLAINED") {
        await tx.suppressionEntry.upsert({
          where: { tenantId_emailHash: { tenantId: event.tenantId, emailHash: recipientHash(recipient.email) } },
          create: {
            tenantId: event.tenantId, emailHash: recipientHash(recipient.email),
            reason: type === "BOUNCED" ? "HARD_BOUNCE" : "COMPLAINT", sourceEventId: event.id,
          },
          update: {
            active: true, reason: type === "BOUNCED" ? "HARD_BOUNCE" : "COMPLAINT",
            sourceEventId: event.id,
          },
        });
        const mailbox = await tx.mailbox.findFirst({
          // The mailbox the message went out from, whose limits it used: the
          // shared one for a send-as message, otherwise the author's own.
          where: {
            tenantId: event.tenantId,
            ...(recipient.message.sentAsMailboxId
              ? { id: recipient.message.sentAsMailboxId }
              : { membership: { tenantId: event.tenantId, userId: recipient.message.authorUserId } }),
          },
        });
        if (mailbox) {
          const updated = await tx.mailbox.update({
            where: { id: mailbox.id },
            data: type === "BOUNCED" ? { bounceCount: { increment: 1 } } : { complaintCount: { increment: 1 } },
          });
          const bounceRate = updated.externalSentCount ? updated.bounceCount / updated.externalSentCount : 1;
          const complaintRate = updated.externalSentCount ? updated.complaintCount / updated.externalSentCount : 1;
          if (bounceRate > 0.05 || complaintRate > 0.001 || (updated.warmupStage === 0 && updated.complaintCount > 0)) {
            await tx.mailbox.update({
              where: { id: mailbox.id },
              data: {
                sendSuspendedAt: new Date(),
                sendSuspensionReason: type === "BOUNCED" ? "Bounce threshold exceeded" : "Complaint threshold exceeded",
              },
            });
          }
        }
      }
      return;
    }

    if (["SPAM_DETECTED", "PHISHING_DETECTED", "MALWARE_DETECTED", "SECURITY_CLEAN"].includes(type)) {
      if (event.normalizedResourceType !== "MESSAGE" || !event.normalizedResourceId) throw new Error("SECURITY_RESOURCE_INVALID");
      const message = await tx.emailMessage.findFirst({
        where: { id: event.normalizedResourceId, tenantId: event.tenantId },
      });
      if (!message) throw new Error("SECURITY_MESSAGE_NOT_FOUND");
      const dangerous = type !== "SECURITY_CLEAN";
      await tx.emailMessage.update({
        where: { id: message.id },
        data: {
          spamStatus: type === "SPAM_DETECTED" ? "SPAM" : type === "PHISHING_DETECTED" ? "PHISHING" : type === "SECURITY_CLEAN" ? "CLEAN" : message.spamStatus,
          malwareStatus: type === "MALWARE_DETECTED" ? "DETECTED" : type === "SECURITY_CLEAN" ? "CLEAN" : message.malwareStatus,
          securityFlags: { provider: event.provider, verdict: type },
          quarantinedAt: dangerous ? new Date() : null,
          quarantineReason: dangerous ? type : null,
        },
      });
      if (dangerous) {
        // Plain spam goes to the member-visible SPAM folder; phishing and
        // malware verdicts still go to QUARANTINE, which only an admin
        // can see — those are a different severity, not the same shelf.
        await tx.mailboxMessage.updateMany({
          where: { tenantId: event.tenantId, messageId: message.id },
          data: { folder: type === "SPAM_DETECTED" ? "SPAM" : "QUARANTINE" },
        });
      }
      if (type === "MALWARE_DETECTED") {
        await tx.messageAttachment.updateMany({
          where: { tenantId: event.tenantId, messageId: message.id },
          data: { scanStatus: "BLOCKED", threatCategory: "MALWARE" },
        });
      }
    }
  }
}

export const deliveryProtectionService = new DeliveryProtectionService();
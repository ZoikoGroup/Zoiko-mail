import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { auditService } from "../audit/audit.service.js";
import { membershipRepository } from "../membership/membership.repository.js";
import { issueSession } from "../auth/auth.service.js";

/** Tickets are deliberately short-lived: they are handed straight to the browser. */
const TICKET_TTL_MS = 60_000;

const hashTicket = (raw: string): string => createHash("sha256").update(raw).digest("hex");

export const ssoService = {
  /**
   * Mint a one-time webmail SSO ticket for a mailbox in the caller's workspace.
   * The caller is a service client bound to the admin workspace; the mailbox is
   * re-checked against that tenant so a client can never reach another
   * workspace. Returns the raw ticket once — only its hash is stored.
   */
  async mintTicket(mailboxId: string, tenantId: string) {
    const mailbox = await prisma.mailbox.findFirst({
      where: { id: mailboxId, tenantId },
      select: { id: true, membershipId: true },
    });
    if (!mailbox || !mailbox.membershipId) {
      throw new AppError("Mailbox not found in this workspace", 404, ErrorCodes.NOT_FOUND);
    }

    const membership = await prisma.tenantMembership.findFirst({
      where: { id: mailbox.membershipId, tenantId, status: "ACTIVE" },
      select: { id: true },
    });
    if (!membership) {
      throw new AppError("Mailbox owner is not an active member", 409, ErrorCodes.CONFLICT);
    }

    const ticket = randomBytes(32).toString("base64url");
    await prisma.ssoTicket.create({
      data: {
        tokenHash: hashTicket(ticket),
        tenantId,
        membershipId: membership.id,
        mailboxId: mailbox.id,
        expiresAt: new Date(Date.now() + TICKET_TTL_MS),
      },
    });

    try {
      await auditService.record({
        tenantId,
        actorType: "PROVIDER",
        eventType: "SSO_TICKET_MINTED",
        targetType: "Mailbox",
        targetId: mailbox.id,
        metadata: { membershipId: membership.id },
      });
    } catch (error) {
      logger.warn({ err: error, mailboxId: mailbox.id }, "Failed to write SSO_TICKET_MINTED audit event");
    }

    return {
      ticket,
      redirectUrl: `${env.APP_URL}/sso?ticket=${ticket}`,
      expiresInSeconds: TICKET_TTL_MS / 1000,
    };
  },

  /**
   * Consume a ticket and mint a real MEMBER session for the mailbox owner.
   *
   * Single-use is enforced atomically: only the first caller flips consumedAt
   * from null, so a replayed ticket claims nothing and is refused. The session
   * is always MEMBER scope — SSO can never open an Owner/Admin/Support console.
   */
  async exchange(ticket: string) {
    const tokenHash = hashTicket(ticket);

    const claimed = await prisma.ssoTicket.updateMany({
      where: { tokenHash, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw new AppError("Invalid or expired SSO ticket", 401, ErrorCodes.UNAUTHORIZED);
    }

    const row = await prisma.ssoTicket.findUnique({ where: { tokenHash } });
    if (!row) {
      throw new AppError("Invalid or expired SSO ticket", 401, ErrorCodes.UNAUTHORIZED);
    }

    const base = await membershipRepository.findByIdForTenant(row.membershipId, row.tenantId);
    if (!base) {
      throw new AppError("Mailbox owner is no longer a member", 409, ErrorCodes.CONFLICT);
    }
    const membership = await membershipRepository.findByUserAndTenant(base.userId, row.tenantId);
    if (!membership || membership.status !== "ACTIVE") {
      throw new AppError("Mailbox owner is not active", 409, ErrorCodes.CONFLICT);
    }

    // Always MEMBER — the customer only ever reaches their own mailbox.
    const session = await issueSession(membership, "MEMBER");

    try {
      await auditService.record({
        tenantId: row.tenantId,
        actorUserId: base.userId,
        actorType: "SYSTEM",
        eventType: "SSO_SESSION_ISSUED",
        targetType: "Mailbox",
        targetId: row.mailboxId,
        metadata: { membershipId: membership.id },
      });
    } catch (error) {
      logger.warn({ err: error, mailboxId: row.mailboxId }, "Failed to write SSO_SESSION_ISSUED audit event");
    }

    return session;
  },
};

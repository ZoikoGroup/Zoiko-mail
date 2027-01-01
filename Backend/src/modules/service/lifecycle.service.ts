import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { logger } from "../../config/logger.js";
import { mailboxAccessService } from "../mail/mailbox-access.service.js";
import { mailService } from "../mail/mail.service.js";
import { membershipService } from "../membership/membership.service.js";
import type { ServiceActor } from "./provisioning.service.js";

/**
 * Mailbox lifecycle on behalf of ZoikoDomains: change password, suspend/restore,
 * delete. Each wraps the platform's own admin service — no new auth or host logic.
 *
 * Suspend is a *full block*: the member is set SUSPENDED (which the auth layer and
 * the SSO exchange both refuse, so sign-in is blocked and refresh tokens are
 * revoked) and sending is suspended as well. Restore reverses both.
 */

/** The actor shapes the wrapped services expect, built from the service caller. */
function mailboxActor(actor: ServiceActor) {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    role: actor.role,
    requestId: actor.requestId,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}
function mailContext(actor: ServiceActor) {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    membershipId: actor.membershipId,
    role: actor.role,
    email: actor.email,
    requestId: actor.requestId,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}
function actorContext(actor: ServiceActor) {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    role: actor.role,
    requestId: actor.requestId,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}

/** Load a mailbox scoped to the caller's workspace; 404 if it is not theirs. */
async function loadMailbox(tenantId: string, mailboxId: string) {
  const mailbox = await prisma.mailbox.findFirst({
    where: { id: mailboxId, tenantId },
    select: { id: true, address: true, membershipId: true },
  });
  if (!mailbox) throw new AppError("Mailbox not found", 404, ErrorCodes.NOT_FOUND);
  return mailbox;
}

export const serviceLifecycleService = {
  async setPassword(actor: ServiceActor, mailboxId: string, password: string) {
    await loadMailbox(actor.tenantId, mailboxId);
    await mailboxAccessService.resetPassword(mailboxId, password, mailboxActor(actor));
    return { mailboxId, passwordSet: true };
  },

  async suspend(actor: ServiceActor, mailboxId: string) {
    const mailbox = await loadMailbox(actor.tenantId, mailboxId);
    // Block sign-in (and revoke live tokens) by suspending the member…
    if (mailbox.membershipId) {
      await membershipService.update(mailbox.membershipId, { status: "SUSPENDED" }, actorContext(actor));
    }
    // …and stop outbound sending.
    await mailService.updateSendingStatus(
      mailboxId,
      { suspended: true, reason: "Suspended from ZoikoDomains" },
      mailContext(actor),
    );
    return { mailboxId, status: "SUSPENDED" };
  },

  async restore(actor: ServiceActor, mailboxId: string) {
    const mailbox = await loadMailbox(actor.tenantId, mailboxId);
    if (mailbox.membershipId) {
      await membershipService.update(mailbox.membershipId, { status: "ACTIVE" }, actorContext(actor));
    }
    await mailService.updateSendingStatus(mailboxId, { suspended: false }, mailContext(actor));
    return { mailboxId, status: "ACTIVE" };
  },

  async remove(actor: ServiceActor, mailboxId: string) {
    const mailbox = await loadMailbox(actor.tenantId, mailboxId);
    await mailService.adminDeleteMailbox(actor.tenantId, mailboxId, mailContext(actor));
    // A ZoikoDomains-provisioned mailbox is one customer = one member. When the
    // customer's last mailbox is gone, remove their workspace membership too, so a
    // deleted customer does not linger as an active member (and can no longer sign in).
    // Guarded and best-effort: membershipService.remove protects owners / the last
    // owner, so an admin's own mailbox never removes their membership; a failure is
    // logged without failing the (already successful) mailbox deletion.
    if (mailbox.membershipId) {
      const otherMailboxes = await prisma.mailbox.count({
        where: { tenantId: actor.tenantId, membershipId: mailbox.membershipId, id: { not: mailboxId } },
      });
      if (otherMailboxes === 0) {
        try {
          await membershipService.remove(mailbox.membershipId, actorContext(actor));
        } catch (error) {
          logger.warn(
            { err: error, mailboxId, membershipId: mailbox.membershipId },
            "Deleted service mailbox but could not remove its membership",
          );
        }
      }
    }
    return { mailboxId, deleted: true };
  },
};

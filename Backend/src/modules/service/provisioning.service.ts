import type { MembershipRole } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { domainService } from "../domain/domain.service.js";
import { mailboxProvisioningService, QUOTA_OPTIONS_GIB } from "../mail/mailbox-provisioning.service.js";
import { membershipService } from "../membership/membership.service.js";
import type { EnsureDomainInput, CreateServiceMailboxInput } from "./provisioning.schema.js";

const GIB = 1024 ** 3;

/** The actor a service call runs as: ZoikoDomains, acting inside one workspace. */
export interface ServiceActor {
  tenantId: string;
  /** The service client's bound membership user; used for audit attribution. */
  userId: string;
  /** The service client's bound membership id. */
  membershipId: string;
  /** The service client's bound membership user email. */
  email: string;
  /** The bound membership's role; used only for audit context. */
  role: MembershipRole;
  requestId?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Snap a requested storage size to the nearest allowed plan quota (never below the request). */
function snapQuotaBytes(storageGb?: number): number {
  const requested = storageGb && storageGb > 0 ? storageGb : 5;
  const chosen = QUOTA_OPTIONS_GIB.find((gib) => gib >= requested) ?? QUOTA_OPTIONS_GIB[QUOTA_OPTIONS_GIB.length - 1]!;
  return chosen * GIB;
}

/**
 * Provisioning on behalf of ZoikoDomains. Composes the platform's own, proven
 * flows rather than re-implementing account creation:
 *   - domains go through domainService.add, then are marked VERIFIED because
 *     ZoikoDomains is the registrar and owns the DNS (the trust decision the
 *     integration is built on);
 *   - mailboxes go through mailboxProvisioningService.create (which makes the
 *     mailbox + an invited member) and then membershipService.claimInvitation
 *     (which sets the initial password and activates the member) — the same
 *     safe-by-construction path a person uses when they accept an invitation.
 */
export const serviceProvisioningService = {
  /** Ensure a mail domain exists for the caller's workspace and is usable for mailboxes. */
  async ensureDomain(actor: ServiceActor, input: EnsureDomainInput) {
    const { domainName } = input;
    const existing = await prisma.mailDomain.findFirst({
      where: { tenantId: actor.tenantId, domainName },
      select: { id: true },
    });

    let id = existing?.id;
    if (!id) {
      const added = await domainService.add(
        { domainName, dnsProvider: "MANUAL" },
        { tenantId: actor.tenantId, userId: actor.userId, requestId: actor.requestId },
      );
      id = added.id;
    }

    // Trust ZoikoDomains as the domain authority: it owns the domain and its DNS,
    // so mark it verified here instead of waiting on Zoiko Mail's own DNS check.
    // Scoped to this workspace only; another workspace cannot be touched.
    //
    // nextCheckAt is cleared so the background DNS verifier never runs on it and
    // reverts this VERIFIED state to FAILED — the records are published by
    // ZoikoDomains, not checked here. (Step 4 adds the merged-records flow.)
    const now = new Date();
    await prisma.mailDomain.update({
      where: { id },
      data: {
        verificationStatus: "VERIFIED",
        status: "ACTIVE",
        sendingEnabled: true,
        activatedAt: now,
        lastVerifiedAt: now,
        nextCheckAt: null,
        verificationDeadlineAt: null,
        consecutiveFailures: 0,
      },
    });

    return { id, domainName, verified: true };
  },

  /**
   * The DNS records an admin has published for a domain, for ZoikoDomains to apply.
   * Empty until the admin clicks Submit in Zoiko Mail (delivered all at once).
   * Scoped to the caller's workspace.
   */
  async getDnsRecords(actor: ServiceActor, domainId: string) {
    return domainService.getPublishedServiceDns(domainId, actor.tenantId);
  },

  /** Create a mailbox with an initial password (ACTIVE member, no invite email). */
  async createMailbox(actor: ServiceActor, input: CreateServiceMailboxInput) {
    const domain = await prisma.mailDomain.findFirst({
      where: { id: input.domainId, tenantId: actor.tenantId },
      select: { id: true, verificationStatus: true },
    });
    if (!domain) throw new AppError("Domain not found", 404, ErrorCodes.NOT_FOUND);

    const context = {
      tenantId: actor.tenantId,
      userId: actor.userId,
      role: actor.role,
      requestId: actor.requestId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    };

    // 1) Create the mailbox + an invited member. (create() re-checks the domain
    //    is verified, so the VERIFIED state set by ensureDomain is required.)
    const created = await mailboxProvisioningService.create(
      {
        domainId: input.domainId,
        localPart: input.localPart,
        displayName: input.displayName,
        quotaBytes: snapQuotaBytes(input.storageGb),
        initialAccess: "INVITE",
      },
      context,
    );

    // 2) If the member was freshly invited, claim the invitation to set the
    //    initial password and activate them. An already-active member (the
    //    address was already a member of this workspace) has no invitation to
    //    claim and keeps their existing password.
    let activated = false;
    if (created.invitationLink) {
      const token = new URL(created.invitationLink).searchParams.get("token");
      if (!token) {
        throw new AppError("Could not read the mailbox setup token", 500, ErrorCodes.INTERNAL_ERROR);
      }
      await membershipService.claimInvitation(
        { invitationToken: token, password: input.password },
        { userId: actor.userId, requestId: actor.requestId, ipAddress: actor.ipAddress ?? null, userAgent: actor.userAgent ?? null },
      );
      activated = true;
    }

    return {
      mailboxId: created.id,
      address: created.address,
      domainId: input.domainId,
      status: created.status,
      passwordSet: activated,
    };
  },
};

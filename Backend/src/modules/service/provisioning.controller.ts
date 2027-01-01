import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { prisma } from "../../config/prisma.js";
import { serviceProvisioningService, type ServiceActor } from "./provisioning.service.js";
import type { EnsureDomainInput, CreateServiceMailboxInput } from "./provisioning.schema.js";

/** Build the acting identity from the verified service token (workspace + bound member). */
export async function serviceActor(req: Request): Promise<ServiceActor> {
  if (!req.serviceAuth) {
    throw new AppError("Service authentication required", 401, ErrorCodes.UNAUTHORIZED);
  }
  // The audit trail attributes provisioning to the service client's bound member.
  const membership = await prisma.tenantMembership.findFirst({
    where: { id: req.serviceAuth.membershipId, tenantId: req.serviceAuth.tenantId },
    select: { id: true, userId: true, role: true, user: { select: { email: true } } },
  });
  if (!membership) {
    throw new AppError("Service client membership is no longer valid", 401, ErrorCodes.UNAUTHORIZED);
  }
  return {
    tenantId: req.serviceAuth.tenantId,
    userId: membership.userId,
    membershipId: membership.id,
    email: membership.user.email,
    role: membership.role,
    requestId: req.requestId,
    ipAddress: req.ip ?? null,
    userAgent: req.header("user-agent") ?? null,
  };
}

/** Service-authenticated: ensure a mail domain exists for the caller's workspace. */
export const ensureDomain = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceProvisioningService.ensureDomain(actor, req.body as EnsureDomainInput);
  sendSuccess(res, 200, result, req.requestId);
});

/** Service-authenticated: the DNS records an admin has published for a domain. */
export const getDomainDnsRecords = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceProvisioningService.getDnsRecords(actor, String(req.params.domainId));
  sendSuccess(res, 200, result, req.requestId);
});

/** Service-authenticated: create a mailbox with an initial password. */
export const createMailbox = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceProvisioningService.createMailbox(actor, req.body as CreateServiceMailboxInput);
  sendSuccess(res, 201, result, req.requestId);
});

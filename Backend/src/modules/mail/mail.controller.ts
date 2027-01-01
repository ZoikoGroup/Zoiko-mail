import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { mailService } from "./mail.service.js";
import { readReceiptsService } from "./read-receipts.service.js";
import { storageService } from "./storage.service.js";
import { previewDocument } from "./attachment-preview.service.js";
import { suggestRecipients } from "./recipient-suggestions.service.js";
import { sharedMailboxService } from "./shared-mailbox.service.js";
import { aliasService } from "./alias.service.js";
import { mailboxProvisioningService } from "./mailbox-provisioning.service.js";
import { mailboxCleanupService } from "./mailbox-cleanup.service.js";
import { mailboxAccessService } from "./mailbox-access.service.js";

function context(req: Request) {
  const tenant = req.tenantContext!;
  return {
    tenantId: tenant.tenantId,
    userId: tenant.userId,
    membershipId: tenant.membershipId,
    role: tenant.role,
    // The console this session was opened for; mailbox access is checked against it.
    workspace: tenant.workspace,
    // The membership's own role, not the session's narrowed one.
    membershipRole: tenant.membershipRole,
    email: tenant.user.email,
    requestId: req.requestId,
    ipAddress: req.ip ?? null,
    userAgent: req.header("user-agent") ?? null,
  };
}

export const createDraft = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.createDraft(req.body, context(req)), req.requestId);
});
export const updateDraft = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.updateDraft(String(req.params.messageId), req.body, context(req)), req.requestId);
});
export const deleteDraft = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.deleteDraft(String(req.params.messageId), context(req)), req.requestId);
});
export const send = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.send(String(req.params.messageId), context(req)), req.requestId);
});
export const schedule = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 202, await mailService.schedule(String(req.params.messageId), req.body.scheduledAt, context(req)), req.requestId);
});
export const cancelSchedule = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.cancelSchedule(String(req.params.messageId), context(req)), req.requestId);
});
export const list = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.list(req.query as never, context(req)), req.requestId);
});
export const unreadCounts = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.unreadCounts(context(req)), req.requestId);
});
export const recipientSuggestions = asyncHandler(async (req: Request, res: Response) => {
  const { q, limit } = req.query as unknown as { q: string; limit: number };
  sendSuccess(res, 200, await suggestRecipients(q, limit, context(req)), req.requestId);
});
export const getMyMailbox = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.getMyMailbox(context(req)), req.requestId);
});
export const storageOverview = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await storageService.overview(context(req)), req.requestId);
});
export const storageRecalculate = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await storageService.recalculate(context(req)), req.requestId);
});
export const snooze = asyncHandler(async (req: Request, res: Response) => {
  const until = req.body.until ? new Date(req.body.until) : null;
  sendSuccess(res, 200, await mailService.snooze(String(req.params.messageId), until, context(req)), req.requestId);
});
export const get = asyncHandler(async (req: Request, res: Response) => {
  const mailboxId = req.query.mailboxId ? String(req.query.mailboxId) : undefined;
  sendSuccess(
    res,
    200,
    await mailService.get(String(req.params.messageId), context(req), mailboxId),
    req.requestId
  );
});
export const updateMailboxItem = asyncHandler(async (req: Request, res: Response) => {
  const mailboxId = req.query.mailboxId ? String(req.query.mailboxId) : undefined;
  sendSuccess(res, 200, await mailService.updateMailboxItem(String(req.params.messageId), req.body, context(req), mailboxId), req.requestId);
});
export const listSharedInboxes = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.listSharedInboxes(context(req)), req.requestId);
});
export const permanentlyDelete = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.permanentlyDelete(String(req.params.messageId), context(req)), req.requestId);
});
export const emptyTrash = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.emptyTrash(context(req)), req.requestId);
});
export const bulkAction = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.bulkAction(req.body, context(req)), req.requestId);
});
export const listLabels = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, { labels: await mailService.listLabels(context(req)) }, req.requestId);
});
export const createLabel = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.createLabel(req.body, context(req)), req.requestId);
});
export const updateLabel = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.updateLabel(String(req.params.labelId), req.body, context(req)), req.requestId);
});
export const deleteLabel = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.deleteLabel(String(req.params.labelId), context(req)), req.requestId);
});
export const assignLabel = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.assignLabel(String(req.params.messageId), String(req.params.labelId), context(req)), req.requestId);
});
export const removeLabel = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.removeLabel(String(req.params.messageId), String(req.params.labelId), context(req)), req.requestId);
});
export const addAttachment = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    201,
    await mailService.addAttachment(String(req.params.messageId), req.file!, context(req)),
    req.requestId
  );
});
export const downloadAttachment = asyncHandler(async (req: Request, res: Response) => {
  const attachment = await mailService.downloadAttachment(
    String(req.params.messageId),
    String(req.params.attachmentId),
    context(req),
    req.query.mailboxId ? String(req.query.mailboxId) : undefined
  );
  res.setHeader("Content-Type", attachment.contentType);
  res.setHeader(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`
  );
  res.setHeader("Content-Length", attachment.data.length);
  res.status(200).send(attachment.data);
});
export const previewAttachment = asyncHandler(async (req: Request, res: Response) => {
  const attachment = await mailService.downloadAttachment(
    String(req.params.messageId),
    String(req.params.attachmentId),
    context(req),
    req.query.mailboxId ? String(req.query.mailboxId) : undefined
  );
  sendSuccess(res, 200, await previewDocument(attachment.fileName, attachment.data), req.requestId);
});
export const previewUpload = asyncHandler(async (req: Request, res: Response) => {
  const file = req.file!;
  sendSuccess(res, 200, await previewDocument(file.originalname, file.buffer), req.requestId);
});
export const deleteAttachment = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    await mailService.deleteAttachment(
      String(req.params.messageId),
      String(req.params.attachmentId),
      context(req)
    ),
    req.requestId
  );
});
export const listDeliveryEvents = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    { events: await mailService.listDeliveryEvents(String(req.params.messageId), context(req)) },
    req.requestId
  );
});
export const listReadReceipts = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await readReceiptsService.forMessage(String(req.params.messageId), context(req)), req.requestId);
});
export const adminListDeliveryEvents = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    { events: await mailService.adminListDeliveryEvents(req.query as { type?: string; limit?: number }, context(req)) },
    req.requestId
  );
});
export const adminDeliveryFailureSummary = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    await mailService.adminDeliveryFailureSummary(
      req.query as unknown as { windowHours: number },
      context(req)
    ),
    req.requestId
  );
});
export const listSendableMailboxes = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.listSendableMailboxes(context(req)), req.requestId);
});

/* ── aliases and forwarding — Data Model §6.17, §6.18 ────────────────── */

export const listMailboxRouting = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(res, 200, await aliasService.list(ctx.tenantId, String(req.params.mailboxId)), req.requestId);
});

export const createAlias = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    201,
    await aliasService.createAlias(ctx.tenantId, String(req.params.mailboxId), req.body.address, ctx),
    req.requestId
  );
});

export const deleteAlias = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await aliasService.deleteAlias(ctx.tenantId, String(req.params.mailboxId), String(req.params.aliasId), ctx),
    req.requestId
  );
});

export const createForwarding = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    201,
    await aliasService.createForwarding(ctx.tenantId, String(req.params.mailboxId), req.body, ctx),
    req.requestId
  );
});

export const deleteForwarding = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await aliasService.deleteForwarding(ctx.tenantId, String(req.params.mailboxId), String(req.params.ruleId), ctx),
    req.requestId
  );
});

/* ── shared mailboxes — Security §10 ─────────────────────────────────── */

export const listSharedMailboxes = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, { groups: await sharedMailboxService.list(context(req).tenantId) }, req.requestId);
});

export const createSharedMailbox = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(res, 201, await sharedMailboxService.create(ctx.tenantId, req.body, ctx), req.requestId);
});

export const listMailboxAssignees = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    { assignees: await sharedMailboxService.assignees(ctx.tenantId, String(req.params.mailboxId)) },
    req.requestId
  );
});

export const assignMailbox = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await sharedMailboxService.assign(ctx.tenantId, String(req.params.mailboxId), req.body, ctx),
    req.requestId
  );
});

export const unassignMailbox = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await sharedMailboxService.unassign(
      ctx.tenantId,
      String(req.params.mailboxId),
      String(req.params.membershipId),
      ctx
    ),
    req.requestId
  );
});

/* ── delegation — RBAC §2 "Delegate mailbox access" ─────────────────────── */

export const listMailboxDelegates = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    {
      delegates: await sharedMailboxService.listDelegates(
        ctx.tenantId,
        String(req.params.mailboxId)
      ),
    },
    req.requestId
  );
});

export const delegateMailbox = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await sharedMailboxService.delegate(ctx.tenantId, String(req.params.mailboxId), req.body, ctx),
    req.requestId
  );
});

export const revokeMailboxDelegate = asyncHandler(async (req: Request, res: Response) => {
  const ctx = context(req);
  sendSuccess(
    res,
    200,
    await sharedMailboxService.revokeDelegate(
      ctx.tenantId,
      String(req.params.mailboxId),
      String(req.params.membershipId),
      ctx
    ),
    req.requestId
  );
});

export const updateSendingStatus = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    await mailService.updateSendingStatus(String(req.params.mailboxId), req.body, context(req)),
    req.requestId
  );
});
export const reply = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.createReply(String(req.params.messageId), req.body, false, context(req)), req.requestId);
});
export const replyAll = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.createReply(String(req.params.messageId), req.body, true, context(req)), req.requestId);
});
export const forward = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.createForward(String(req.params.messageId), req.body, context(req)), req.requestId);
});

// ─── Admin: Mailbox management ────────────────────────────────────────────────

export const listAllMailboxes = asyncHandler(async (req: Request, res: Response) => {
  const tenant = req.tenantContext!;
  sendSuccess(res, 200, await mailService.listAllMailboxes(tenant.tenantId), req.requestId);
});

export const adminMailboxCandidates = asyncHandler(async (req: Request, res: Response) => {
  // Never cached: this list has to match the database at the moment the
  // dialog asks, or it offers people who were removed seconds ago.
  res.setHeader("Cache-Control", "no-store");
  sendSuccess(res, 200, { members: await mailService.adminMailboxCandidates(req.tenantContext!.tenantId) }, req.requestId);
});

export const adminCreateMailbox = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await mailService.adminCreateMailbox(
    req.tenantContext!.tenantId,
    { membershipId: req.body.membershipId, newMember: req.body.newMember, domainId: req.body.domainId, localPart: req.body.localPart, workspaces: req.body.workspaces },
    context(req)
  ), req.requestId);
});

// ─── Admin: Hosted mailbox provisioning (Create Email) ───────────────────────

export const mailboxProvisioningOptions = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxProvisioningService.options(req.tenantContext!.tenantId), req.requestId);
});

/**
 * 201 when the mail host confirmed the account, or when the mailbox lives in
 * Zoiko's own store and needs no account; 202 when the record exists
 * but the host half did not finish (failed or interrupted). The body says
 * which, and a retry finishes it without creating a second mailbox.
 */
/**
 * The invitation link, when email is off, goes back to the admin who asked and
 * is kept out of the 24-hour replay copy the idempotency layer stores.
 */
const INVITATION_LINK_FIELDS = ["invitationLink"];

export const provisionMailbox = asyncHandler(async (req: Request, res: Response) => {
  res.locals.redactFromReplay = INVITATION_LINK_FIELDS;
  const result = await mailboxProvisioningService.create(req.body, context(req));
  // A Zoiko-store mailbox (no provider) has no host half to finish: it is
  // complete the moment it is created.
  const complete = result.provisioningStatus === "PROVISIONED" || result.provider === null;
  sendSuccess(res, complete ? 201 : 202, result, req.requestId);
});

export const getMailboxProvisioning = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxProvisioningService.get(String(req.params.mailboxId), req.tenantContext!.tenantId), req.requestId);
});

export const retryMailboxProvisioning = asyncHandler(async (req: Request, res: Response) => {
  res.locals.redactFromReplay = INVITATION_LINK_FIELDS;
  sendSuccess(res, 200, await mailboxProvisioningService.retry(String(req.params.mailboxId), context(req)), req.requestId);
});

export const resendMailboxInvitation = asyncHandler(async (req: Request, res: Response) => {
  res.locals.redactFromReplay = INVITATION_LINK_FIELDS;
  sendSuccess(res, 200, await mailboxProvisioningService.resendInvitation(String(req.params.mailboxId), context(req)), req.requestId);
});

export const adminUpdateMailbox = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.adminUpdateMailbox(
    req.tenantContext!.tenantId,
    String(req.params.mailboxId),
    req.body,
    context(req)
  ), req.requestId);
});

/**
 * 200 when the mailbox is gone; 202 for a hosted mailbox, whose deletion
 * finishes once the mail host confirms the account is removed.
 */
export const adminDeleteMailbox = asyncHandler(async (req: Request, res: Response) => {
  const result = await mailService.adminDeleteMailbox(req.tenantContext!.tenantId, String(req.params.mailboxId), context(req));
  sendSuccess(res, result.deleted ? 200 : 202, result, req.requestId);
});

export const retryMailboxDeletion = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxCleanupService.retryDeletion(String(req.params.mailboxId), context(req)), req.requestId);
});

// ─── Add these to mail.controller.ts ─────────────────────────────────────────

export const getSignature = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailService.getSignature(context(req)), req.requestId);
});

export const updateSignature = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    await mailService.updateSignature(req.body.signature, context(req)),
    req.requestId
  );
});
export const updateMailboxWorkspaces = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxAccessService.updateWorkspaces(String(req.params.mailboxId), req.body.workspaces, context(req)), req.requestId);
});
export const getMailboxCredentialStatus = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxAccessService.credentialStatus(String(req.params.mailboxId), context(req)), req.requestId);
});
export const resetMailboxCredentials = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxAccessService.resetPassword(String(req.params.mailboxId), req.body.newPassword, context(req)), req.requestId);
});
export const sendMailboxCredentialResetEmail = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await mailboxAccessService.sendResetEmail(String(req.params.mailboxId), context(req)), req.requestId);
});

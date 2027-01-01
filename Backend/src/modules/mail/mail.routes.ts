import { Router } from "express";
import { requireCapabilityWhen, authenticate, idempotency, requireCapability, tenantContext, validate } from "../../common/middleware/index.js";
import * as controller from "./mail.controller.js";
import { attachmentUpload } from "./attachment.middleware.js";
import { provisionMailboxSchema, resetMailboxCredentialsSchema, updateMailboxWorkspacesSchema } from "./mail.schema.js";
import { requireMailboxInWorkspace } from "./mailbox-workspace.guard.js";
import { recipientSuggestionsQuerySchema } from "./mail.schema.js";
import { adminDeliveryEventsQuerySchema, adminDeliverySummaryQuerySchema,updateSignatureSchema, adminUpdateMailboxSchema, adminCreateMailboxSchema, assignMailboxSchema, delegateMailboxSchema, createSharedMailboxSchema, mailboxAssigneeParamsSchema, createAliasSchema, createForwardingSchema, aliasParamsSchema, forwardingParamsSchema, attachmentParamsSchema, bulkMailboxActionSchema, createDraftSchema, createLabelSchema, forwardSchema, labelIdParamsSchema, listMailSchema, mailboxIdParamsSchema, mailboxScopeSchema, messageIdParamsSchema, messageLabelParamsSchema, replySchema, scheduleDraftSchema, snoozeMailboxItemSchema, updateDraftSchema, updateLabelSchema, updateMailboxItemSchema, updateSendingStatusSchema } from "./mail.schema.js";

const mailRouter = Router();
// `mail.own.rw` rather than the three role names it used to list. The matrix
// holds it as OWN for Owner, Admin and Member and gives it to Support in no
// form, so this is the same gate stated once in the place that defines it —
// and the admin paths below still add their own capability on top. The role
// list was a second copy of a matrix row, which is how the two drift.
mailRouter.use(authenticate, tenantContext, requireCapability("mail.own.rw"), idempotency);
// The caller's own mail only opens in the workspaces their mailbox is
// assigned to. The admin routes manage mailboxes rather than open one, so
// they are not subject to the caller's own assignment.
mailRouter.use(requireMailboxInWorkspace({ skip: (req) => req.path.startsWith("/admin/") }));
// Admin literal paths MUST be registered before any /:messageId routes,
// otherwise "/admin/delivery-events" is captured as messageId="admin".
// The count goes before the feed: both are exact literals so Express would
// match either way, but keeping the more specific path first is the habit that
// stops the next nested route being swallowed.
mailRouter.get(
  "/admin/delivery-events/summary",
  requireCapability("workspace.mailboxes.manage"),
  validate(adminDeliverySummaryQuerySchema, "query"),
  controller.adminDeliveryFailureSummary
);
mailRouter.get(
  "/admin/delivery-events",
  requireCapability("workspace.mailboxes.manage"),
  validate(adminDeliveryEventsQuerySchema, "query"),
  controller.adminListDeliveryEvents
);
// Same rule for the unread-count badge endpoint.
// The compose screen's From picker. Above /:messageId so "send-as" is not
// parsed as a message id.
mailRouter.get("/send-as", controller.listSendableMailboxes);
mailRouter.get("/unread-counts", controller.unreadCounts);
// The shared and delegated mailboxes this person can read, with unread
// counts. Literal path, above "/:messageId" like the two above.
mailRouter.get("/shared-inboxes", controller.listSharedInboxes);
// The caller's own mailbox: account menu + storage meter. Literal path, so
// it must sit above "/:messageId" for the same reason "/send-as" does.
mailRouter.get("/mailbox", controller.getMyMailbox);
// Where the storage went, and an exact recount. Literal paths, above "/:messageId".
mailRouter.get("/storage", controller.storageOverview);
mailRouter.post("/storage/recalculate", controller.storageRecalculate);
// To/Cc/Bcc autocomplete from the caller's own sent and received mail.
// Literal path, above "/:messageId".
mailRouter.get("/recipient-suggestions", validate(recipientSuggestionsQuerySchema, "query"), controller.recipientSuggestions);
mailRouter.get("/", validate(listMailSchema, "query"), controller.list);
mailRouter.post("/drafts", validate(createDraftSchema), controller.createDraft);
mailRouter.patch("/bulk", validate(bulkMailboxActionSchema), controller.bulkAction);
mailRouter.get("/labels", controller.listLabels);
mailRouter.post("/labels", validate(createLabelSchema), controller.createLabel);
mailRouter.patch("/labels/:labelId", validate(labelIdParamsSchema, "params"), validate(updateLabelSchema), controller.updateLabel);
mailRouter.delete("/labels/:labelId", validate(labelIdParamsSchema, "params"), controller.deleteLabel);
mailRouter.delete("/trash", controller.emptyTrash);
// The same preview for a file still in the composer, before it is uploaded.
// Read and answered; nothing is stored.
mailRouter.post("/attachments/preview", attachmentUpload, controller.previewUpload);
mailRouter.post("/drafts/:messageId/attachments", validate(messageIdParamsSchema, "params"), attachmentUpload, controller.addAttachment);
// A readable preview of a stored attachment the browser cannot draw itself
// (a legacy .doc). Same access as downloading it.
mailRouter.get("/:messageId/attachments/:attachmentId/preview", validate(attachmentParamsSchema, "params"), validate(mailboxScopeSchema, "query"), controller.previewAttachment);
mailRouter.get("/:messageId/attachments/:attachmentId", validate(attachmentParamsSchema, "params"), validate(mailboxScopeSchema, "query"), controller.downloadAttachment);
mailRouter.delete("/drafts/:messageId/attachments/:attachmentId", validate(attachmentParamsSchema, "params"), controller.deleteAttachment);

mailRouter.get("/signature", controller.getSignature);
mailRouter.patch("/signature", validate(updateSignatureSchema), controller.updateSignature);

mailRouter.patch("/:messageId/snooze", validate(messageIdParamsSchema, "params"), validate(snoozeMailboxItemSchema), controller.snooze);
mailRouter.get("/:messageId/delivery-events", validate(messageIdParamsSchema, "params"), controller.listDeliveryEvents);
mailRouter.get("/:messageId/read-receipts", validate(messageIdParamsSchema, "params"), controller.listReadReceipts);
mailRouter.post("/:messageId/reply", validate(messageIdParamsSchema, "params"), validate(replySchema), controller.reply);
mailRouter.post("/:messageId/reply-all", validate(messageIdParamsSchema, "params"), validate(replySchema), controller.replyAll);
mailRouter.post("/:messageId/forward", validate(messageIdParamsSchema, "params"), validate(forwardSchema), controller.forward);
mailRouter.put("/:messageId/labels/:labelId", validate(messageLabelParamsSchema, "params"), controller.assignLabel);
mailRouter.delete("/:messageId/labels/:labelId", validate(messageLabelParamsSchema, "params"), controller.removeLabel);

// ─── Admin: Mailbox management (must be before /:messageId wildcard) ──────────
// ─── Shared mailboxes and group addresses — Security §10 ─────────────────
// Gated on workspace.groups.manage, which the matrix gives Owner and Admin
// and withholds from Member. Registered before "/admin/mailboxes/:mailboxId"
// so "shared" is not read as a mailbox id.
mailRouter.get(
  "/admin/shared-mailboxes",
  requireCapability("workspace.groups.manage"),
  controller.listSharedMailboxes
);
mailRouter.post(
  "/admin/shared-mailboxes",
  requireCapability("workspace.groups.manage"),
  validate(createSharedMailboxSchema),
  controller.createSharedMailbox
);
mailRouter.get(
  "/admin/shared-mailboxes/:mailboxId/assignees",
  requireCapability("workspace.groups.manage"),
  validate(mailboxIdParamsSchema, "params"),
  controller.listMailboxAssignees
);
mailRouter.post(
  "/admin/shared-mailboxes/:mailboxId/assignees",
  requireCapability("workspace.groups.manage"),
  validate(mailboxIdParamsSchema, "params"),
  validate(assignMailboxSchema),
  controller.assignMailbox
);
mailRouter.delete(
  "/admin/shared-mailboxes/:mailboxId/assignees/:membershipId",
  requireCapability("workspace.groups.manage"),
  validate(mailboxAssigneeParamsSchema, "params"),
  controller.unassignMailbox
);
// ─── Aliases and forwarding — Data Model §6.17, §6.18, Security §9 ──────
// Under the mailbox they belong to, and gated the same way mailbox settings
// are. Registered before "/admin/mailboxes/:mailboxId" so the nested paths
// are not swallowed by the patch route.
mailRouter.get(
  "/admin/mailboxes/:mailboxId/routing",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  controller.listMailboxRouting
);
// ─── Delegation — RBAC §2 "Delegate mailbox access", §3, §9.1 ───────────
// Its own capability rather than workspace.mailboxes.manage: managing a
// mailbox is changing the thing, delegating it is handing someone else the
// contents, and §9.1 makes the second conditional on tenant policy while the
// first is not. One gate cannot say both. Registered before the
// "/admin/mailboxes/:mailboxId" patch route so the nested path survives.
mailRouter.get(
  "/admin/mailboxes/:mailboxId/delegates",
  requireCapability("mailbox.delegate"),
  validate(mailboxIdParamsSchema, "params"),
  controller.listMailboxDelegates
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/delegates",
  requireCapability("mailbox.delegate"),
  validate(mailboxIdParamsSchema, "params"),
  validate(delegateMailboxSchema),
  controller.delegateMailbox
);
mailRouter.delete(
  "/admin/mailboxes/:mailboxId/delegates/:membershipId",
  requireCapability("mailbox.delegate"),
  validate(mailboxAssigneeParamsSchema, "params"),
  controller.revokeMailboxDelegate
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/aliases",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  validate(createAliasSchema),
  controller.createAlias
);
mailRouter.delete(
  "/admin/mailboxes/:mailboxId/aliases/:aliasId",
  requireCapability("workspace.mailboxes.manage"),
  validate(aliasParamsSchema, "params"),
  controller.deleteAlias
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/forwarding",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  validate(createForwardingSchema),
  controller.createForwarding
);
mailRouter.delete(
  "/admin/mailboxes/:mailboxId/forwarding/:ruleId",
  requireCapability("workspace.mailboxes.manage"),
  validate(forwardingParamsSchema, "params"),
  controller.deleteForwarding
);
// ─── Hosted mailbox provisioning (Create Email) ──────────────────────────
// Literal paths above "/admin/mailboxes/:mailboxId" so "provision" and
// "provisioning-options" are not read as mailbox ids. Creating an address
// also invites its owner, so both gates apply: managing mailboxes and
// inviting members. Owner and Admin hold both; Member and Support neither.
mailRouter.get(
  "/admin/mailboxes/provisioning-options",
  requireCapability("workspace.mailboxes.manage"),
  controller.mailboxProvisioningOptions
);
mailRouter.post(
  "/admin/mailboxes/provision",
  requireCapability("workspace.mailboxes.manage"),
  requireCapability("people.invite.member"),
  validate(provisionMailboxSchema),
  controller.provisionMailbox
);
mailRouter.get(
  "/admin/mailboxes/:mailboxId/provisioning",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  controller.getMailboxProvisioning
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/provisioning/retry",
  requireCapability("workspace.mailboxes.manage"),
  requireCapability("people.invite.member"),
  validate(mailboxIdParamsSchema, "params"),
  controller.retryMailboxProvisioning
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/invitation/resend",
  requireCapability("workspace.mailboxes.manage"),
  requireCapability("people.invite.member"),
  validate(mailboxIdParamsSchema, "params"),
  controller.resendMailboxInvitation
);
// ─── Workspace assignment ────────────────────────────────────────────────
// Which workspace consoles a mailbox opens in. Managing a mailbox, so the
// same gate as its other settings.
mailRouter.put(
  "/admin/mailboxes/:mailboxId/workspaces",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  validate(updateMailboxWorkspacesSchema),
  controller.updateMailboxWorkspaces
);
// ─── Owner credentials ───────────────────────────────────────────────────
// Reading what the dialog may offer is routine. Setting a password is its
// own step-up capability, and the service adds the member-management role
// ceiling (an Admin never sets an Owner's password) and refuses accounts
// that also sign in to another workspace. Sending a reset code lets the
// owner choose the password themselves, so it needs only mailbox management.
mailRouter.get(
  "/admin/mailboxes/:mailboxId/credentials",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  controller.getMailboxCredentialStatus
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/credentials",
  requireCapability("workspace.mailboxes.manage"),
  requireCapability("people.credentials.reset"),
  validate(mailboxIdParamsSchema, "params"),
  validate(resetMailboxCredentialsSchema),
  controller.resetMailboxCredentials
);
mailRouter.post(
  "/admin/mailboxes/:mailboxId/credentials/reset-email",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  controller.sendMailboxCredentialResetEmail
);
mailRouter.get("/admin/mailboxes", requireCapability("workspace.mailboxes.manage"), controller.listAllMailboxes);
mailRouter.get("/admin/mailbox-candidates", requireCapability("workspace.mailboxes.manage"), controller.adminMailboxCandidates);
// Adding a new person here also invites them, so it needs the invite
// capability too — a mailbox screen must not be a way around the Users one.
const inviteCapability = requireCapability("people.invite.member");
mailRouter.post(
  "/admin/mailboxes",
  requireCapability("workspace.mailboxes.manage"),
  validate(adminCreateMailboxSchema),
  (req, res, next) => (req.body?.newMember ? inviteCapability(req, res, next) : next()),
  controller.adminCreateMailbox
);
// Destructive, and step-up per RBAC §2. The mailbox is expected to be
// suspended first and an export offered; that sequencing is the console's,
// but the fresh authentication is enforced here.
mailRouter.delete("/admin/mailboxes/:mailboxId", requireCapability("workspace.mailboxes.delete"), validate(mailboxIdParamsSchema, "params"), controller.adminDeleteMailbox);
// Puts a dead-lettered hosted deletion back in the queue. Same capability as
// the delete it continues, so it needs the same fresh authentication.
mailRouter.post(
  "/admin/mailboxes/:mailboxId/deletion/retry",
  requireCapability("workspace.mailboxes.delete"),
  validate(mailboxIdParamsSchema, "params"),
  controller.retryMailboxDeletion
);
// Declared before the ":mailboxId" patch so "sending" is not read as an update
// field set on the mailbox itself.
mailRouter.patch(
  "/admin/mailboxes/:mailboxId/sending",
  requireCapability("workspace.mailboxes.sending"),
  validate(mailboxIdParamsSchema, "params"),
  validate(updateSendingStatusSchema),
  controller.updateSendingStatus
);
mailRouter.patch(
  "/admin/mailboxes/:mailboxId",
  requireCapability("workspace.mailboxes.manage"),
  validate(mailboxIdParamsSchema, "params"),
  validate(adminUpdateMailboxSchema),
  // RBAC §2 "Enable AI on restricted mailbox": Owner/Admin explicit, step-up.
  // Only on the way in. Restricting a mailbox is the safe direction and must
  // stay one click, or the control that protects a mailbox is harder to reach
  // than the one that exposes it.
  requireCapabilityWhen((req) =>
    req.body?.aiEnabled === true ? "mailbox.ai.enable" : null
  ),
  controller.adminUpdateMailbox
);

mailRouter.get(
  "/:messageId",
  validate(messageIdParamsSchema, "params"),
  validate(mailboxScopeSchema, "query"),
  controller.get
);
mailRouter.patch("/:messageId", validate(messageIdParamsSchema, "params"), validate(mailboxScopeSchema, "query"), validate(updateMailboxItemSchema), controller.updateMailboxItem);
mailRouter.delete("/:messageId", validate(messageIdParamsSchema, "params"), controller.permanentlyDelete);
mailRouter.patch("/drafts/:messageId", validate(messageIdParamsSchema, "params"), validate(updateDraftSchema), controller.updateDraft);
mailRouter.delete("/drafts/:messageId", validate(messageIdParamsSchema, "params"), controller.deleteDraft);
mailRouter.post("/drafts/:messageId/send", validate(messageIdParamsSchema, "params"), controller.send);
mailRouter.post("/drafts/:messageId/schedule", validate(messageIdParamsSchema, "params"), validate(scheduleDraftSchema), controller.schedule);
mailRouter.delete("/drafts/:messageId/schedule", validate(messageIdParamsSchema, "params"), controller.cancelSchedule);

export { mailRouter };
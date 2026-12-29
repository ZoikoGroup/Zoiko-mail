import { z } from "zod";

const emailSchema = z.string().trim().email().max(320).transform((value) => value.toLowerCase());
const recipientsSchema = z.object({
  to: z.array(emailSchema).min(1).max(100),
  cc: z.array(emailSchema).max(100).default([]),
  bcc: z.array(emailSchema).max(100).default([]),
});

export const createDraftSchema = z.object({
  subject: z.string().trim().max(998).default(""),
  textBody: z.string().max(2_000_000).nullable().optional(),
  htmlBody: z.string().max(2_000_000).nullable().optional(),
  recipients: recipientsSchema,
  /**
   * Send as a shared mailbox instead of your own — Security §10.
   *
   * Absent means your own mailbox, which is what every existing caller gets.
   * Present requires `canSend` on that mailbox; until now that permission was
   * stored and returned but never enforced anywhere, because there was no way
   * to send as a shared mailbox at all.
   */
  sendAsMailboxId: z.string().uuid().optional(),
});

export const updateDraftSchema = createDraftSchema.partial();
export const messageIdParamsSchema = z.object({ messageId: z.string().uuid() });
export const scheduleDraftSchema = z.object({
  scheduledAt: z.coerce.date()
    .refine((value) => value.getTime() >= Date.now() + 60_000, "Schedule time must be at least one minute in the future")
    .refine((value) => value.getTime() <= Date.now() + 366 * 24 * 60 * 60 * 1000, "Schedule time must be within one year"),
});
export const attachmentParamsSchema = z.object({
  messageId: z.string().uuid(),
  attachmentId: z.string().uuid(),
});
export const mailboxIdParamsSchema = z.object({ mailboxId: z.string().uuid() });

/** Reading one message out of a shared mailbox rather than one's own. */
export const mailboxScopeSchema = z.object({ mailboxId: z.string().uuid().optional() });
export const updateSendingStatusSchema = z.object({
  suspended: z.boolean(),
  reason: z.string().trim().min(3).max(500).optional(),
}).superRefine((value, context) => {
  if (value.suspended && !value.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "Reason is required when suspending sending" });
  }
});
/**
 * Admin-editable mailbox attributes.
 *
 * Deliberately narrow. `address` is absent because it is the mailbox's
 * identity — renaming it would break routing and the tenant-unique
 * constraint, so a rename is a create-and-migrate, not a patch. The counters
 * (storageUsed, bounceCount, warmupDailyCount, …) are system-maintained; an
 * operator editing them would be falsifying the record the abuse controls read.
 * Sending suspension has its own route because it requires a reason.
 *
 * At least one field must be present, so an empty body is a 400 rather than a
 * silent no-op that reads as success.
 */
export const adminUpdateMailboxSchema = z
  .object({
    // Bytes. Floor is 1 MiB; a zero-quota mailbox would bounce everything.
    storageLimit: z.coerce
      .number()
      .int()
      .min(1_048_576)
      .max(1_099_511_627_776)
      .optional(),
    // Per-day send cap overriding the warm-up ladder. Null clears the override
    // and returns the mailbox to the standard schedule.
    customWarmupCap: z.coerce.number().int().min(1).max(100_000).nullable().optional(),
    // Whether AI may process this mailbox (AC-008). Turning it off is what
    // makes a mailbox "restricted" in the security spec's sense.
    aiEnabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

/* ── shared mailboxes — Security §10 ─────────────────────────────────── */

export const createSharedMailboxSchema = z.object({
  address: emailSchema,
  // SHARED holds mail the assignees read; DISTRIBUTION only fans out.
  type: z.enum(["SHARED", "DISTRIBUTION"]).default("SHARED"),
});

/**
 * Four separable permissions, per §10. Omitted fields default to read-only
 * rather than to the caller's last values: widening access should be typed
 * out, not inherited.
 */
export const assignMailboxSchema = z.object({
  membershipId: z.string().uuid(),
  canRead: z.boolean().optional(),
  canSend: z.boolean().optional(),
  canManage: z.boolean().optional(),
  canAssign: z.boolean().optional(),
});

/**
 * The workspace consoles a mailbox can be opened in. At least one: a mailbox
 * that opens nowhere is unreachable mail. Duplicates are collapsed by the
 * service rather than refused.
 */
export const mailboxWorkspacesSchema = z
  .array(z.enum(["MEMBER", "SUPPORT", "ADMIN", "OWNER"]))
  .min(1, "Choose at least one workspace")
  .max(8);

export const updateMailboxWorkspacesSchema = z.object({ workspaces: mailboxWorkspacesSchema }).strict();

/**
 * A new sign-in password for a mailbox's owner, typed twice.
 *
 * Stricter than self-registration (a letter and a digit as well as the
 * length) because the person choosing it is not the person who will use it.
 */
export const resetMailboxCredentialsSchema = z
  .object({
    newPassword: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters")
      .refine((value) => value.trim() === value, "Password cannot start or end with a space")
      .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), "Password must contain at least one letter and one number"),
    confirmPassword: z.string().max(128),
  })
  .strict()
  .refine((value) => value.newPassword === value.confirmPassword, {
    message: "The passwords do not match",
    path: ["confirmPassword"],
  });

/**
 * Provisioning a member's mailbox.
 *
 * `domainId` is optional so callers that predate it keep working, and the
 * service falls back to the member's registration address when it is absent.
 * The local part is validated in the service against what an address can
 * actually carry, next to the domain it will be joined to.
 */
export const adminCreateMailboxSchema = z.object({
  membershipId: z.string().uuid().optional(),
  /** Someone not in the workspace yet: invited, with the mailbox ready for them. */
  newMember: z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
  }).strict().optional(),
  domainId: z.string().uuid().optional(),
  localPart: z.string().trim().min(1).max(320).optional(),
  /** Defaults to the Member workspace only. */
  workspaces: mailboxWorkspacesSchema.optional(),
}).refine((value) => Boolean(value.membershipId) !== Boolean(value.newMember), {
  message: "Choose an existing member or describe a new one, not both",
  path: ["membershipId"],
});

/**
 * Create a hosted mailbox — the Create Email form.
 *
 * Carries business data only. The tenant comes from the session, the domain
 * is re-checked against it, and the address is composed on the server from
 * the domain's own name, so the browser cannot name a domain it does not own.
 */
export const provisionMailboxSchema = z.object({
  domainId: z.string().uuid(),
  localPart: z.string().trim().min(1).max(64),
  displayName: z.string().trim().min(1).max(120),
  quotaBytes: z.number().int().positive(),
  /** The only access method offered: a secure invitation. Explicit so a second one is a deliberate change. */
  initialAccess: z.literal("INVITE"),
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  /** Defaults to the Member workspace only. */
  workspaces: mailboxWorkspacesSchema.optional(),
}).strict();
export type ProvisionMailboxInput = z.infer<typeof provisionMailboxSchema>;

export const mailboxAssigneeParamsSchema = z.object({
  mailboxId: z.string().uuid(),
  membershipId: z.string().uuid(),
});

/**
 * Delegating one person's mailbox to another — RBAC §2, §3, §9.1.
 *
 * `canAssign` is absent rather than optional: the service refuses to grant it
 * on a personal mailbox, because a delegate who can re-delegate turns one
 * decision into a chain nobody approved. Leaving it out of the schema means
 * the refusal is a 400 naming the field instead of a silently dropped one.
 */
export const delegateMailboxSchema = z
  .object({
    membershipId: z.string().uuid(),
    canRead: z.boolean().optional(),
    canSend: z.boolean().optional(),
    canManage: z.boolean().optional(),
  })
  // Strict on purpose. Zod's default is to strip what it does not know, so a
  // caller asking for `canAssign` would get a 200 and a grant without it —
  // reading as "delegation can re-delegate" to anyone who tried it once and
  // saw success. Refusing by name is the honest answer.
  .strict();

/* ── aliases and forwarding — Data Model §6.17, §6.18 ────────────────── */

export const createAliasSchema = z.object({ address: emailSchema });

export const createForwardingSchema = z.object({
  forwardToAddress: emailSchema,
  // Default true: a rule that silently stops delivering to the mailbox is a
  // surprising default for something an operator sets on someone else's mail.
  keepCopy: z.boolean().default(true),
});

export const aliasParamsSchema = z.object({
  mailboxId: z.string().uuid(),
  aliasId: z.string().uuid(),
});

export const forwardingParamsSchema = z.object({
  mailboxId: z.string().uuid(),
  ruleId: z.string().uuid(),
});

export const listMailSchema = z.object({
  // SNOOZED, SCHEDULED and STARRED are not MailFolder column values — they
  // are view filters the service translates into a where clause. See
  // mail.service.ts#list for exactly how each one resolves.
  folder: z.enum([
    "DRAFTS", "INBOX", "ARCHIVE", "SENT", "TRASH", "QUARANTINE", "SPAM",
    "SNOOZED", "SCHEDULED", "STARRED",
  ]).default("INBOX"),
  // Absent means the caller's own mailbox, which is what every existing
  // caller gets. Present means a shared mailbox they must hold read on.
  mailboxId: z.string().uuid().optional(),
  starredOnly: z.coerce.boolean().default(false),
  unreadOnly: z.coerce.boolean().default(false),
  labelId: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
  from: z.string().trim().min(1).max(200).optional(),
  to: z.string().trim().min(1).max(200).optional(),
  hasAttachment: z.coerce.boolean().optional(),
  dateAfter: z.coerce.date().optional(),
  dateBefore: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
// The composer's To/Cc/Bcc autocomplete. What the person has typed so far;
// one character is enough to start suggesting.
export const recipientSuggestionsQuerySchema = z.object({
  // Control characters (NUL above all, which Postgres refuses in text) are
  // dropped first: they are never part of a name or an address. \p{Cc} is
  // every C0 and C1 control, DEL included.
  q: z.string().transform((value) => value.replace(/\p{Cc}/gu, "")).pipe(z.string().trim().min(1).max(100)),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
export const adminDeliveryEventsQuerySchema = z.object({
  type: z.enum([
    "ACCEPTED", "QUEUED", "DELIVERED", "DEFERRED", "FAILED", "BOUNCED",
    "COMPLAINED", "REJECTED", "BLOCKED", "SUPPRESSED", "RATE_LIMITED", "PROVIDER_ERROR",
  ]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
/**
 * Trailing window for the delivery-failure count.
 *
 * Capped at a week: the dashboard tile asks about recent operational health,
 * and an unbounded window would turn a cheap aggregate into a full-table
 * count as a workspace ages.
 */
export const adminDeliverySummaryQuerySchema = z.object({
  windowHours: z.coerce.number().int().min(1).max(168).default(24),
});
export const updateMailboxItemSchema = z.object({
  isRead: z.boolean().optional(),
  isStarred: z.boolean().optional(),
  folder: z.enum(["INBOX", "ARCHIVE", "TRASH", "SPAM"]).optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one change is required");

/**
 * Snooze (or unsnooze, with `until: null`) a single INBOX message.
 *
 * Deliberately its own endpoint rather than folded into updateMailboxItemSchema:
 * snoozing doesn't change `folder` (see the schema comment on
 * MailboxMessage.snoozedUntil), so it isn't a "folder move" the way archive
 * or trash are, and giving it its own route keeps that true at the API
 * surface too.
 */
export const snoozeMailboxItemSchema = z.object({
  until: z.coerce.date()
    .refine((value) => value.getTime() > Date.now(), "Snooze time must be in the future")
    .nullable(),
});

export const bulkMailboxActionSchema = z.object({
  messageIds: z.array(z.string().uuid()).min(1).max(100)
    .transform((ids) => [...new Set(ids)]),
  action: z.enum([
    "MARK_READ", "MARK_UNREAD", "STAR", "UNSTAR", "ARCHIVE", "TRASH", "RESTORE",
    "SPAM", "NOT_SPAM",
  ]),
});

export const labelIdParamsSchema = z.object({ labelId: z.string().uuid() });
export const messageLabelParamsSchema = z.object({
  messageId: z.string().uuid(),
  labelId: z.string().uuid(),
});
export const createLabelSchema = z.object({
  name: z.string().trim().min(1).max(50),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toUpperCase()),
});
export const updateLabelSchema = createLabelSchema.partial()
  .refine((value) => Object.keys(value).length > 0, "At least one change is required");

export const replySchema = z.object({
  textBody: z.string().max(2_000_000).nullable().optional(),
  htmlBody: z.string().max(2_000_000).nullable().optional(),
  // Replying as a shared mailbox is the shape the support workflow actually
  // takes: the message being answered sits in the team mailbox, and the answer
  // has to go out from it rather than from whoever happened to pick it up.
  sendAsMailboxId: z.string().uuid().optional(),
  // The composer already put the quoted original into the body. It has to:
  // every autosave replaces the body, so a quote added only here at creation
  // would be gone by the time the reply is sent. Without it, the server adds
  // the quote itself, as it always has for other callers.
  includesQuote: z.boolean().optional(),
});

export const forwardSchema = replySchema.extend({
  recipients: recipientsSchema,
});

export const updateSignatureSchema = z.object({
  signature: z.string().max(5000).nullable(),
});

export type UpdateSignatureInput = z.infer<typeof updateSignatureSchema>;
export type CreateDraftInput = z.infer<typeof createDraftSchema>;
export type UpdateDraftInput = z.infer<typeof updateDraftSchema>;
export type ListMailInput = z.infer<typeof listMailSchema>;
export type UpdateMailboxItemInput = z.infer<typeof updateMailboxItemSchema>;
export type SnoozeMailboxItemInput = z.infer<typeof snoozeMailboxItemSchema>;
export type BulkMailboxActionInput = z.infer<typeof bulkMailboxActionSchema>;
export type CreateLabelInput = z.infer<typeof createLabelSchema>;
export type UpdateLabelInput = z.infer<typeof updateLabelSchema>;
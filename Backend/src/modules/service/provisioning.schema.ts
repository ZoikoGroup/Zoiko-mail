import { z } from "zod";

/**
 * Service-API provisioning requests from ZoikoDomains. The caller's workspace
 * (tenant) is taken from the service token, never from the body — a service
 * client can only ever provision inside its own workspace.
 */

export const ensureDomainSchema = z
  .object({
    domainName: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?=.{1,253}$)(?!-)(?:[a-z0-9-]+\.)+[a-z]{2,63}$/, "Enter a valid domain name"),
  })
  .strict();
export type EnsureDomainInput = z.infer<typeof ensureDomainSchema>;

export const createServiceMailboxSchema = z
  .object({
    domainId: z.string().uuid(),
    localPart: z.string().trim().min(1).max(64),
    displayName: z.string().trim().min(1).max(120),
    /** The initial sign-in password ZoikoDomains sets for the mailbox (for IMAP/SMTP). */
    password: z.string().min(8).max(200),
    /** Desired storage in GiB; snapped to the nearest allowed plan quota. Defaults to 5. */
    storageGb: z.number().int().positive().max(100).optional(),
  })
  .strict();
export type CreateServiceMailboxInput = z.infer<typeof createServiceMailboxSchema>;

/** Set a new sign-in password for a mailbox (lifecycle mirroring from ZoikoDomains). */
export const setMailboxPasswordSchema = z
  .object({
    password: z.string().min(8).max(200),
  })
  .strict();
export type SetMailboxPasswordInput = z.infer<typeof setMailboxPasswordSchema>;

/** Mailbox id in the URL path. */
export const mailboxIdParamSchema = z.object({ mailboxId: z.string().uuid() }).strict();

/** Domain id in the URL path. */
export const domainIdParamSchema = z.object({ domainId: z.string().uuid() }).strict();

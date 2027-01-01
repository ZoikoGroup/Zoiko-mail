import { z } from "zod";

/** Mint an SSO ticket for one mailbox (the mailbox's id in Zoiko Mail). */
export const mintSsoTicketSchema = z
  .object({
    mailboxId: z.string().uuid(),
  })
  .strict();

/** Exchange a one-time ticket for a webmail session. */
export const ssoExchangeSchema = z
  .object({
    ticket: z.string().min(16).max(256),
  })
  .strict();

export type MintSsoTicketInput = z.infer<typeof mintSsoTicketSchema>;
export type SsoExchangeInput = z.infer<typeof ssoExchangeSchema>;

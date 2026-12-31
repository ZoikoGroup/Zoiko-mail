import { z } from "zod";

/** Client-credentials exchange for a service token (ZoikoDomains integration). */
export const serviceTokenSchema = z
  .object({
    clientId: z.string().min(8).max(128),
    clientSecret: z.string().min(16).max(256),
  })
  .strict();

export type ServiceTokenInput = z.infer<typeof serviceTokenSchema>;

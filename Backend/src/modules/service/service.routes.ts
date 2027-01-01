import { Router } from "express";
import { env } from "../../config/env.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { validate } from "../../common/middleware/index.js";
import { loginRateLimit } from "../../common/middleware/authRateLimit.js";
import { serviceAuthenticate } from "../../common/middleware/serviceAuthenticate.js";
import { serviceTokenSchema } from "./service.schema.js";
import { mintSsoTicketSchema } from "./sso.schema.js";
import { ensureDomainSchema, createServiceMailboxSchema, setMailboxPasswordSchema, mailboxIdParamSchema, domainIdParamSchema } from "./provisioning.schema.js";
import * as controller from "./service.controller.js";
import * as ssoController from "./sso.controller.js";
import * as provisioningController from "./provisioning.controller.js";
import * as lifecycleController from "./lifecycle.controller.js";

/**
 * Service API — the machine surface ZoikoDomains calls. The whole router is
 * dark unless SERVICE_API_ENABLED is set: with it off every path 404s, so
 * mounting it changes nothing until a ServiceClient is deliberately seeded and
 * the flag is turned on.
 */
export const serviceRouter = Router();

serviceRouter.use((_req, _res, next) => {
  if (!env.SERVICE_API_ENABLED) {
    next(new AppError("Not found", 404, ErrorCodes.NOT_FOUND));
    return;
  }
  next();
});

// Credential exchange. Rate-limited on the same limiter as sign-in: it takes a
// client secret and must not be a brute-force oracle.
serviceRouter.post("/auth/token", loginRateLimit, validate(serviceTokenSchema), controller.issueToken);

// Mint a one-time webmail SSO ticket for a mailbox in the caller's workspace.
// Requires a valid service token (serviceAuthenticate), which carries the
// admin workspace the ticket is scoped to.
serviceRouter.post("/sso/tickets", serviceAuthenticate, validate(mintSsoTicketSchema), ssoController.mintTicket);

// Provisioning: ZoikoDomains creates domains and mailboxes inside its own
// workspace (the tenant is taken from the service token, never the body).
serviceRouter.post("/domains", serviceAuthenticate, validate(ensureDomainSchema), provisioningController.ensureDomain);
// The admin-published DNS record set for a domain (empty until the admin Submits).
serviceRouter.get("/domains/:domainId/dns-records", serviceAuthenticate, validate(domainIdParamSchema, "params"), provisioningController.getDomainDnsRecords);
serviceRouter.post("/mailboxes", serviceAuthenticate, validate(createServiceMailboxSchema), provisioningController.createMailbox);

// Mailbox lifecycle: change password, suspend (full block), restore, delete.
serviceRouter.put(
  "/mailboxes/:mailboxId/password",
  serviceAuthenticate,
  validate(mailboxIdParamSchema, "params"),
  validate(setMailboxPasswordSchema),
  lifecycleController.setPassword,
);
serviceRouter.post(
  "/mailboxes/:mailboxId/suspend",
  serviceAuthenticate,
  validate(mailboxIdParamSchema, "params"),
  lifecycleController.suspend,
);
serviceRouter.post(
  "/mailboxes/:mailboxId/restore",
  serviceAuthenticate,
  validate(mailboxIdParamSchema, "params"),
  lifecycleController.restore,
);
serviceRouter.delete(
  "/mailboxes/:mailboxId",
  serviceAuthenticate,
  validate(mailboxIdParamSchema, "params"),
  lifecycleController.remove,
);

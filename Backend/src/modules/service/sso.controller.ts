import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { ssoService } from "./sso.service.js";
import type { MintSsoTicketInput, SsoExchangeInput } from "./sso.schema.js";

/** Service-authenticated: mint a one-time SSO ticket for a mailbox. */
export const mintTicket = asyncHandler(async (req: Request, res: Response) => {
  if (!req.serviceAuth) {
    throw new AppError("Service authentication required", 401, ErrorCodes.UNAUTHORIZED);
  }
  const { mailboxId } = req.body as MintSsoTicketInput;
  const result = await ssoService.mintTicket(mailboxId, req.serviceAuth.tenantId);
  sendSuccess(res, 201, result, req.requestId);
});

/** Public: exchange a one-time ticket for a webmail session (access + refresh). */
export const exchange = asyncHandler(async (req: Request, res: Response) => {
  const { ticket } = req.body as SsoExchangeInput;
  const session = await ssoService.exchange(ticket);
  sendSuccess(
    res,
    200,
    {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: session.expiresIn,
      user: session.user,
      tenant: session.tenant,
      membership: session.membership,
    },
    req.requestId
  );
});

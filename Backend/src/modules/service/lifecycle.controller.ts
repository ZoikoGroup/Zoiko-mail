import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { serviceActor } from "./provisioning.controller.js";
import { serviceLifecycleService } from "./lifecycle.service.js";
import type { SetMailboxPasswordInput } from "./provisioning.schema.js";

/** Service-authenticated: set a new sign-in password for a mailbox. */
export const setPassword = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const { password } = req.body as SetMailboxPasswordInput;
  const result = await serviceLifecycleService.setPassword(actor, String(req.params.mailboxId), password);
  sendSuccess(res, 200, result, req.requestId);
});

/** Service-authenticated: fully block a mailbox (sign-in + sending). */
export const suspend = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceLifecycleService.suspend(actor, String(req.params.mailboxId));
  sendSuccess(res, 200, result, req.requestId);
});

/** Service-authenticated: restore a suspended mailbox. */
export const restore = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceLifecycleService.restore(actor, String(req.params.mailboxId));
  sendSuccess(res, 200, result, req.requestId);
});

/** Service-authenticated: delete a mailbox. */
export const remove = asyncHandler(async (req: Request, res: Response) => {
  const actor = await serviceActor(req);
  const result = await serviceLifecycleService.remove(actor, String(req.params.mailboxId));
  sendSuccess(res, 200, result, req.requestId);
});

import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { serviceAuthService } from "./service.service.js";
import type { ServiceTokenInput } from "./service.schema.js";

export const issueToken = asyncHandler(async (req: Request, res: Response) => {
  const { clientId, clientSecret } = req.body as ServiceTokenInput;
  const result = await serviceAuthService.issueToken(clientId, clientSecret);
  sendSuccess(res, 200, result, req.requestId);
});

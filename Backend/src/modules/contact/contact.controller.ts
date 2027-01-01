import type { Request, Response } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import { contactService } from "./contact.service.js";
import { activitySchema, groupMembersSchema, listContactsSchema, searchSchema } from "./contact.schema.js";

function context(req: Request) {
  const tenant = req.tenantContext!;
  return {
    tenantId: tenant.tenantId,
    userId: tenant.userId,
    membershipId: tenant.membershipId,
    workspace: tenant.workspace,
    requestId: req.requestId,
    ipAddress: req.ip ?? null,
    userAgent: req.header("user-agent") ?? null,
  };
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.list(listContactsSchema.parse(req.query), context(req)), req.requestId);
});

export const summary = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.summary(context(req)), req.requestId);
});

export const getById = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.getById(String(req.params.contactId), context(req)), req.requestId);
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 201, await contactService.create(req.body, context(req)), req.requestId);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(
    res,
    200,
    await contactService.update(String(req.params.contactId), req.body, context(req)),
    req.requestId
  );
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  await contactService.delete(String(req.params.contactId), context(req));
  sendSuccess(res, 204, null, req.requestId);
});

export const importContacts = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.importContacts(req.body, context(req)), req.requestId);
});

export const directory = asyncHandler(async (req: Request, res: Response) => {
  const { q } = searchSchema.parse(req.query);
  sendSuccess(res, 200, await contactService.directory(q, context(req)), req.requestId);
});

export const otherContacts = asyncHandler(async (req: Request, res: Response) => {
  const { q } = searchSchema.parse(req.query);
  sendSuccess(res, 200, await contactService.otherContacts(q, context(req)), req.requestId);
});

export const groupMembers = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.groupMembers(groupMembersSchema.parse(req.query), context(req)), req.requestId);
});

export const activity = asyncHandler(async (req: Request, res: Response) => {
  const { email } = activitySchema.parse(req.query);
  sendSuccess(res, 200, await contactService.activity(email, context(req)), req.requestId);
});

export const duplicates = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.duplicates(context(req)), req.requestId);
});

export const merge = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.merge(req.body, context(req)), req.requestId);
});

export const listTags = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, 200, await contactService.listTags(context(req)), req.requestId);
});

export const suggest = asyncHandler(async (req: Request, res: Response) => {
  const q = String(req.query.q ?? "");
  sendSuccess(res, 200, await contactService.suggest(q, context(req)), req.requestId);
});

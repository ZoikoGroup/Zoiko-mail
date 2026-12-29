import { Router, type Request } from "express";
import { authenticateStaff, requireSupportAccess, validate } from "../../common/middleware/index.js";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { sendSuccess } from "../../common/utils/response.js";
import {
  createContentSchema,
  reasonSchema,
  submissionParamsSchema,
  submissionQuerySchema,
  submissionUpdateSchema,
  switchSchema,
  versionParamsSchema,
  withdrawSchema,
  wordingSchema,
} from "./public-alet.schema.js";
import { publicAletStaffService as service, type StaffActor } from "./public-alet.staff.service.js";

/**
 * Content approval for the public chatbot, in the Zoiko staff console. It
 * reads and writes public wording only, never a workspace's data, so it needs
 * no support grant; its own audit trail records every change.
 */
export const publicAletStaffRouter = Router();
publicAletStaffRouter.use(authenticateStaff, requireSupportAccess);

const actor = (req: Request): StaffActor => ({ userId: req.staffAuth!.userId, requestId: req.requestId });
const id = (req: Request) => String(req.params.versionId);
const version = validate(versionParamsSchema, "params");

publicAletStaffRouter.get("/", asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.overview(), req.requestId);
}));
publicAletStaffRouter.post("/content", validate(createContentSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 201, await service.create(req.body, actor(req)), req.requestId);
}));
publicAletStaffRouter.put("/versions/:versionId", version, validate(wordingSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.editDraft(id(req), req.body, actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/revise", version, validate(wordingSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 201, await service.revise(id(req), req.body, actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/submit", version, asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.submit(id(req), actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/send-back", version, validate(reasonSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.sendBack(id(req), req.body.reason, actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/approve", version, asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.approve(id(req), actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/publish", version, asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.publish(id(req), actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/versions/:versionId/withdraw", version, validate(withdrawSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.withdraw(id(req), req.body, actor(req)), req.requestId);
}));
const submission = validate(submissionParamsSchema, "params");
publicAletStaffRouter.get("/submissions", validate(submissionQuerySchema, "query"), asyncHandler(async (req, res) => {
  const { status, page } = submissionQuerySchema.parse(req.query);
  sendSuccess(res, 200, await service.submissions(status, page, actor(req)), req.requestId);
}));
publicAletStaffRouter.get("/submissions/:submissionId", submission, asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.openSubmission(String(req.params.submissionId), actor(req)), req.requestId);
}));
publicAletStaffRouter.put("/submissions/:submissionId", submission, validate(submissionUpdateSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.updateSubmission(String(req.params.submissionId), req.body, actor(req)), req.requestId);
}));
publicAletStaffRouter.post("/submissions/:submissionId/delete", submission, validate(reasonSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.deleteSubmission(String(req.params.submissionId), req.body.reason, actor(req)), req.requestId);
}));
publicAletStaffRouter.put("/switches", validate(switchSchema), asyncHandler(async (req, res) => {
  sendSuccess(res, 200, await service.setSwitch(req.body, actor(req)), req.requestId);
}));

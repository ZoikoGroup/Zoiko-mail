import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { validate } from "../../common/middleware/validate.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { sendSuccess } from "../../common/utils/response.js";
import { env } from "../../config/env.js";
import { GUIDE_TOPIC_IDS, type LinkKey } from "./public-alet.catalog.js";
import { keyParamsSchema, linkParamsSchema, searchSchema } from "./public-alet.schema.js";
import { publicAletService } from "./public-alet.service.js";
import { looksLikeSecret } from "./secret-screen.js";

/**
 * The public chatbot's API. No sign-in, no session, no cookies: it only reads
 * published content, so there is nothing to identify a visitor by and nothing
 * about them is stored.
 *
 * Mounted in app.ts ahead of the general rate limiter and JSON parser. The
 * general limit is one small allowance per address for the whole API, so an
 * office of visitors reading help would otherwise use up its own sign-ins.
 */
function limiter(max: number) {
  return rateLimit({
    windowMs: env.PUBLIC_ALET_RATE_LIMIT_WINDOW_MS,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        error: { code: ErrorCodes.PUBLIC_RATE_LIMIT, message: "Too many requests. Please try again shortly." },
        requestId: req.requestId,
      });
    },
  });
}

const open = asyncHandler(async (_req: Request, _res: Response, next: NextFunction) => {
  await publicAletService.assertOpen();
  next();
});

export const publicAletRouter = Router();

publicAletRouter.use(limiter(env.PUBLIC_ALET_RATE_LIMIT_MAX));
publicAletRouter.use(express.json({ limit: "4kb" }));
publicAletRouter.use((_req, res, next) => {
  // A withdrawn answer must not live on in a browser or proxy cache.
  res.setHeader("Cache-Control", "no-store");
  next();
});

publicAletRouter.get(
  "/config",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.config(), req.requestId);
  })
);

publicAletRouter.use(open);

publicAletRouter.get(
  "/help/topics",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.topics(), req.requestId);
  })
);

publicAletRouter.get(
  "/help/topics/:topic",
  asyncHandler(async (req, res) => {
    const topic = String(req.params.topic);
    if (!GUIDE_TOPIC_IDS.includes(topic)) {
      throw new AppError("No published guide was found.", 404, ErrorCodes.SOURCE_UNVERIFIED);
    }
    sendSuccess(res, 200, await publicAletService.topicGuides(topic), req.requestId);
  })
);

publicAletRouter.post(
  "/help/search",
  limiter(env.PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX),
  validate(searchSchema),
  asyncHandler(async (req, res) => {
    if (looksLikeSecret(req.body.query)) {
      throw new AppError(
        "That looks like a password, code or key. Remove it and ask again.",
        400,
        ErrorCodes.VALIDATION_ERROR,
        { reason: "SENSITIVE_INPUT" }
      );
    }
    sendSuccess(res, 200, await publicAletService.search(req.body), req.requestId);
  })
);

publicAletRouter.get(
  "/help/articles/:key",
  validate(keyParamsSchema, "params"),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.guide(String(req.params.key)), req.requestId);
  })
);

publicAletRouter.get(
  "/claims",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.claims(), req.requestId);
  })
);

publicAletRouter.get(
  "/capabilities",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.onboarding(), req.requestId);
  })
);

publicAletRouter.get(
  "/links/:key",
  validate(linkParamsSchema, "params"),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.link(req.params.key as LinkKey), req.requestId);
  })
);

// Nothing else exists here. Answered before the authenticated API is reached.
publicAletRouter.use((_req, _res, next) => next(new AppError("Not found", 404, ErrorCodes.NOT_FOUND)));

// A body that is too large or not JSON is the caller's mistake, not a fault.
publicAletRouter.use((error: unknown, _req: Request, _res: Response, next: NextFunction) => {
  const status = (error as { status?: number } | null)?.status;
  if (!(error instanceof AppError) && (status === 400 || status === 413)) {
    next(new AppError("The request could not be read.", status, ErrorCodes.VALIDATION_ERROR));
    return;
  }
  next(error);
});

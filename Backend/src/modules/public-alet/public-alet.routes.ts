import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { asyncHandler } from "../../common/middleware/asyncHandler.js";
import { validate } from "../../common/middleware/validate.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { sendSuccess } from "../../common/utils/response.js";
import { env } from "../../config/env.js";
import { GUIDE_TOPIC_IDS, type LinkKey, voiceOn } from "./public-alet.catalog.js";
import { publicAletAnswers } from "./public-alet.answers.js";
import {
  containsSecret,
  keyParamsSchema,
  linkParamsSchema,
  questionSchema,
  ratingSchema,
  refsSchema,
  reportSchema,
  requestKeyParamsSchema,
  requestSchema,
  searchSchema,
  speechSchema,
  startSessionSchema,
  submitSchema,
  usageSchema,
} from "./public-alet.schema.js";
import { publicAletService } from "./public-alet.service.js";
import { SESSION_HEADER, guestSessions } from "./public-alet.sessions.js";
import { say, warmVoice } from "./public-alet.speech.js";
import { publicAletSubmissions } from "./public-alet.submissions.js";

/**
 * The public chatbot's API. No sign-in and no cookies. Reading published
 * content needs nothing from the visitor. A guest session, where one is used,
 * is a random token that says nothing about who holds it.
 *
 * Mounted in app.ts ahead of the general rate limiter and JSON parser. The
 * general limit is one small allowance per address for the whole API, so an
 * office of visitors reading help would otherwise use up its own sign-ins.
 */
function limiter(max: number, windowMs = env.PUBLIC_ALET_RATE_LIMIT_WINDOW_MS) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
    handler: (req, res) => {
      const reset = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const retryAfterSeconds = reset ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000)) : Math.ceil(windowMs / 1000);
      res.status(429).json({
        success: false,
        error: { code: ErrorCodes.PUBLIC_RATE_LIMIT, message: "Too many requests. Please try again shortly.", details: { retryAfterSeconds } },
        requestId: req.requestId,
      });
    },
  });
}

const open = asyncHandler(async (_req: Request, _res: Response, next: NextFunction) => {
  await publicAletService.assertOpen();
  next();
});

/** Refused before it is used for anything, and never repeated back. */
const screen = (req: Request, _res: Response, next: NextFunction) => {
  next(
    containsSecret(req.body)
      ? new AppError("That looks like a password, code, key or email header. Remove it and try again.", 400, ErrorCodes.VALIDATION_ERROR, {
          reason: "SENSITIVE_INPUT",
        })
      : undefined
  );
};

/** Asking for a workspace, person or role is refused by name, not ignored. */
const PRIVATE_FIELDS = new Set(["tenantid", "workspaceid", "organizationid", "userid", "accountid", "mailboxid", "messageid", "role", "roles", "permissions", "scope", "scopes"]);
const guestScope = (req: Request, _res: Response, next: NextFunction) => {
  const asks = (value: unknown): boolean =>
    typeof value === "object" && value !== null && Object.entries(value).some(([key, v]) => PRIVATE_FIELDS.has(key.toLowerCase().replace(/_/g, "")) || asks(v));
  next(asks(req.body) || asks(req.query) ? new AppError("The public chat has no access to workspaces, accounts or mailboxes.", 403, ErrorCodes.GUEST_SCOPE_DENIED) : undefined);
};

const token = (req: Request) => req.header(SESSION_HEADER);
const requestKey = (req: Request) => req.header("idempotency-key") ?? "";

export const publicAletRouter = Router();

// Opening a page and counting have an allowance of their own. Otherwise a busy
// office would use up the one request without which the chat cannot appear.
const general = limiter(env.PUBLIC_ALET_RATE_LIMIT_MAX);
const pages = limiter(env.PUBLIC_ALET_RATE_LIMIT_MAX * 5);
const totals = limiter(env.PUBLIC_ALET_RATE_LIMIT_MAX);
publicAletRouter.use((req, res, next) => (req.path === "/config" ? pages : req.path === "/usage" ? totals : general)(req, res, next));
publicAletRouter.use(express.json({ limit: "24kb" }));
publicAletRouter.use((_req, res, next) => {
  // A withdrawn answer must not live on in a browser or proxy cache.
  res.setHeader("Cache-Control", "no-store");
  // Every reply says when it was made and under which privacy notice.
  const send = res.json.bind(res);
  res.json = (body: object) => send({ ...body, serverTime: new Date().toISOString(), policyVersion: env.PUBLIC_ALET_NOTICE_VERSION ?? null });
  next();
});
publicAletRouter.use(guestScope);

publicAletRouter.get(
  "/config",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.config(), req.requestId);
  })
);

// Before the "is it on" check: a visitor can still end their session after
// staff stop the chatbot. The answer is the same whether or not it existed.
publicAletRouter.delete(
  "/sessions/current",
  asyncHandler(async (req, res) => {
    await guestSessions.end(req.header(SESSION_HEADER));
    sendSuccess(res, 200, { ended: true }, req.requestId);
  })
);

// For somebody whose connection failed before they heard whether it was saved.
// Also before the check, because stopping the chatbot loses no saved request.
publicAletRouter.get(
  "/requests/by-key/:key",
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await guestSessions.outcome(token(req), String(req.params.key)), req.requestId);
  })
);

publicAletRouter.use(open);

publicAletRouter.post(
  "/sessions",
  limiter(env.PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX),
  validate(startSessionSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 201, await guestSessions.start(req.body.locale), req.requestId);
  })
);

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
  // Before the lines are joined, which would hide a pasted email.
  screen,
  validate(searchSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.search(req.body), req.requestId);
  })
);

// Asked before something kept in the chat window is shown a second time.
publicAletRouter.post(
  "/help/current",
  validate(refsSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.current(req.body.refs), req.requestId);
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
  "/links/:key",
  validate(linkParamsSchema, "params"),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletService.link(req.params.key as LinkKey), req.requestId);
  })
);

for (const [path, screenKey, read] of [
  ["/capabilities", "start", publicAletService.onboarding],
  ["/problems", "problems", publicAletService.problems],
  ["/plans", "plans", publicAletService.plans],
  ["/status", "status", publicAletService.status],
  ["/moving", "moving", publicAletService.moving],
] as const) {
  publicAletRouter.get(
    path,
    asyncHandler(async (req, res) => {
      await publicAletService.assertScreen(screenKey);
      sendSuccess(res, 200, await read(), req.requestId);
    })
  );
}

publicAletRouter.post(
  "/answers",
  limiter(env.PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX),
  limiter(env.PUBLIC_ALET_AI_ADDRESS_LIMIT, 86_400_000),
  screen,
  validate(questionSchema),
  asyncHandler(async (req, res) => {
    await publicAletService.assertAnswers();
    // A lost connection does not stop it: the visitor can ask what became of it.
    sendSuccess(res, 200, await publicAletAnswers.ask(token(req), req.body, { key: requestKey(req), requestId: req.requestId }), req.requestId);
  })
);

// After a lost connection: still being written, done, or never received.
publicAletRouter.get(
  "/answers/by-key/:key",
  validate(requestKeyParamsSchema, "params"),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletAnswers.outcome(token(req), String(req.params.key)), req.requestId);
  })
);

publicAletRouter.delete(
  "/answers/by-key/:key",
  validate(requestKeyParamsSchema, "params"),
  asyncHandler(async (req, res) => {
    publicAletAnswers.stop(token(req), String(req.params.key));
    sendSuccess(res, 200, { stopped: true }, req.requestId);
  })
);

// One of a fixed list of names, added to the day's total. Nothing about who or what.
publicAletRouter.post(
  "/usage",
  validate(usageSchema),
  asyncHandler(async (req, res) => {
    await guestSessions.count(req.body.event);
    res.status(204).end();
  })
);

// Reads one sentence aloud. The text is kept in no log and sent to no one.
publicAletRouter.post(
  "/speech",
  limiter(env.PUBLIC_ALET_SPEECH_RATE_LIMIT_MAX),
  screen,
  validate(speechSchema),
  asyncHandler(async (req, res) => {
    if (!voiceOn()) throw new AppError("Reading aloud is not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE);
    if (!req.body.text) {
      warmVoice();
      res.status(204).end();
      return;
    }
    res.type("audio/wav").send(await say(req.body.text));
  })
);

const submitLimiter = limiter(env.PUBLIC_ALET_SUBMIT_RATE_LIMIT_MAX);

publicAletRouter.post(
  "/requests/preview",
  submitLimiter,
  screen,
  validate(requestSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletSubmissions.preview(token(req), req.body), req.requestId);
  })
);

publicAletRouter.post(
  "/requests",
  submitLimiter,
  screen,
  validate(submitSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 201, await publicAletSubmissions.submit(token(req), requestKey(req), req.requestId, req.body), req.requestId);
  })
);

publicAletRouter.post(
  "/reports",
  submitLimiter,
  screen,
  validate(reportSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 201, await publicAletSubmissions.report(token(req), requestKey(req), req.requestId, req.body), req.requestId);
  })
);

publicAletRouter.post(
  "/ratings",
  validate(ratingSchema),
  asyncHandler(async (req, res) => {
    sendSuccess(res, 200, await publicAletSubmissions.rate(token(req), req.body), req.requestId);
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

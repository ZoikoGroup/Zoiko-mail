import type { NextFunction, Request, Response } from "express";
import { logger } from "../../config/logger.js";
import { operationalMetrics } from "../../config/operationalMetrics.js";

const PUBLIC_CHAT = "/api/v1/public/alet";
/** Express matches addresses in any case, so this does too. */
const isPublicChat = (req: Request) => (req.originalUrl.toLowerCase() + "/").startsWith(`${PUBLIC_CHAT}/`) || req.originalUrl.toLowerCase().startsWith(`${PUBLIC_CHAT}?`);

/**
 * The address to write in a log. A visitor to the public chatbot can put any
 * text in one, so for those only the route it matched is given.
 */
export function pathForLog(req: Request): string {
  if (!isPublicChat(req)) return req.path;
  const route = (req.route as { path?: unknown } | undefined)?.path;
  return `${PUBLIC_CHAT}${typeof route === "string" ? route : "/*"}`;
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = process.hrtime.bigint();
  operationalMetrics.requestStarted();

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    operationalMetrics.requestFinished(res.statusCode, durationMs);
    const details = {
      requestId: req.requestId,
      method: req.method,
      path: pathForLog(req),
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      // Visitors to the public chatbot are anonymous, so their address and
      // browser are not kept. Rate limiting still uses the address, in memory.
      ...(isPublicChat(req)
        ? {}
        : { ipAddress: req.ip, userAgent: req.header("user-agent") }),
    };

    if (res.statusCode >= 500) logger.error(details, "Request completed");
    else if (res.statusCode >= 400) logger.warn(details, "Request completed");
    else logger.info(details, "Request completed");
  });

  next();
}

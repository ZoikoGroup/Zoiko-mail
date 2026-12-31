import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../errors/AppError.js";
import { ErrorCodes } from "../errors/errorCodes.js";
import { serviceTokenSecret } from "../../modules/service/service.service.js";
import type { ServiceTokenPayload } from "../types/jwt.js";

function isServiceTokenPayload(value: unknown): value is ServiceTokenPayload {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.sub === "string" &&
    typeof p.serviceClientId === "string" &&
    typeof p.tenantId === "string" &&
    typeof p.membershipId === "string" &&
    Array.isArray(p.scopes) &&
    p.type === "service"
  );
}

/**
 * Authenticates a machine caller (ZoikoDomains). Verifies the service JWT, then
 * re-checks the ServiceClient row is still present and active, so a revoked
 * client stops working on its next call rather than only at token expiry.
 *
 * Wired to NO route in this phase: it exists so the token it verifies has a
 * verifier, and so later phases can gate specific service routes on it. When
 * SERVICE_API_ENABLED is false the whole surface is dark (404).
 */
export async function serviceAuthenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  if (!env.SERVICE_API_ENABLED) {
    next(new AppError("Service API is disabled", 404, ErrorCodes.NOT_FOUND));
    return;
  }

  const header = req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : null;
  if (!token) {
    next(new AppError("Service authentication required", 401, ErrorCodes.UNAUTHORIZED));
    return;
  }

  try {
    const decoded = jwt.verify(token, serviceTokenSecret());
    if (!isServiceTokenPayload(decoded)) {
      next(new AppError("Invalid service token", 401, ErrorCodes.TOKEN_INVALID));
      return;
    }

    const client = await prisma.serviceClient.findUnique({ where: { id: decoded.serviceClientId } });
    if (!client || !client.active) {
      next(new AppError("Service client is not active", 401, ErrorCodes.UNAUTHORIZED));
      return;
    }

    req.serviceAuth = {
      serviceClientId: client.id,
      clientId: client.clientId,
      tenantId: decoded.tenantId,
      membershipId: decoded.membershipId,
      scopes: decoded.scopes,
      type: "service",
    };
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      next(new AppError("Service token expired", 401, ErrorCodes.TOKEN_EXPIRED));
      return;
    }
    if (error instanceof jwt.JsonWebTokenError) {
      next(new AppError("Invalid service token", 401, ErrorCodes.TOKEN_INVALID));
      return;
    }
    next(error);
  }
}

import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { auditService } from "../audit/audit.service.js";
import type { ServiceTokenPayload } from "../../common/types/jwt.js";

/**
 * The key service tokens are signed and verified with. A separate key when one
 * is configured (SERVICE_API_JWT_SECRET), the user-session key otherwise — so
 * leaving it unset changes nothing. Kept here so the signer and the verifier
 * (serviceAuthenticate) resolve it the same way.
 */
export const serviceTokenSecret = (): string => env.SERVICE_API_JWT_SECRET ?? env.JWT_ACCESS_SECRET;

/**
 * A real bcrypt hash of a random value, compared against when no client row
 * matches, so a wrong client id and a wrong secret take the same time to
 * refuse — the lookup does not become a client-id oracle. Computed once and
 * cached; it never matches any real secret.
 */
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash(randomUUID(), env.BCRYPT_ROUNDS);
  }
  return dummyHashPromise;
}

export const serviceAuthService = {
  async issueToken(clientId: string, clientSecret: string) {
    const client = await prisma.serviceClient.findUnique({ where: { clientId } });
    const ok = await bcrypt.compare(clientSecret, client?.secretHash ?? (await dummyHash()));
    if (!client || !client.active || !ok) {
      throw new AppError("Invalid client credentials", 401, ErrorCodes.UNAUTHORIZED);
    }

    const payload: ServiceTokenPayload = {
      sub: client.clientId,
      serviceClientId: client.id,
      tenantId: client.tenantId,
      membershipId: client.membershipId,
      scopes: client.scopes,
      type: "service",
      jti: randomUUID(),
    };
    const accessToken = jwt.sign(payload, serviceTokenSecret(), {
      expiresIn: env.SERVICE_API_TOKEN_EXPIRES_IN as jwt.SignOptions["expiresIn"],
    });

    await prisma.serviceClient.update({ where: { id: client.id }, data: { lastUsedAt: new Date() } });

    // Best-effort audit trail. Never allowed to fail a token issue: a service
    // client's tenant is a real workspace in production (so the FK holds), but
    // if the write fails for any reason it is logged, not thrown.
    try {
      await auditService.record({
        tenantId: client.tenantId,
        actorType: "PROVIDER",
        eventType: "SERVICE_TOKEN_ISSUED",
        targetType: "ServiceClient",
        targetId: client.id,
        metadata: { clientId: client.clientId, scopes: client.scopes, jti: payload.jti },
      });
    } catch (error) {
      logger.warn({ err: error, serviceClientId: client.id }, "Failed to write SERVICE_TOKEN_ISSUED audit event");
    }

    return {
      accessToken,
      tokenType: "Bearer" as const,
      expiresIn: env.SERVICE_API_TOKEN_EXPIRES_IN,
      scopes: client.scopes,
    };
  },
};

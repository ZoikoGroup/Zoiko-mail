import { createPublicKey, type KeyObject } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";

/**
 * Verifies a Microsoft identity platform (Entra ID, v2.0) ID token — the
 * "Continue with Microsoft" counterpart to google.verifier.ts.
 *
 * As with Google, no client secret is involved: the browser completes the
 * authorization-code + PKCE exchange itself (an Entra single-page-application
 * registration) and hands us the ID token. What makes accepting it safe is
 * what is checked here:
 *
 *   signature   against Microsoft's published signing keys (JWKS);
 *   audience    must be our sign-in app, so a token minted for any other
 *               application, even a validly signed one, is refused;
 *   issuer      must be the v2.0 issuer of the tenant the token names;
 *   expiry      enforced by jsonwebtoken, with a minute of clock tolerance;
 *   tenant      optionally restricted by MICROSOFT_SIGNIN_ALLOWED_TENANTS;
 *   email       only accepted when Microsoft vouches that it is verified.
 *
 * The last one matters most. In a work or school tenant the `email` claim is
 * an attribute an administrator of *that* tenant can set to anything, so
 * trusting it would let somebody's own tenant assert `ceo@yourcompany.com`
 * and be linked to that account (the "nOAuth" class of takeover). Microsoft's
 * mitigation is the `xms_edov` optional claim ("email domain owner
 * verified"), which must be added to the app registration's ID token. Personal
 * Microsoft accounts verify the address themselves.
 */

const JWKS_URL = "https://login.microsoftonline.com/common/discovery/v2.0/keys";
/** Personal Microsoft accounts (Outlook.com, Hotmail, Live) all share this tenant id. */
const CONSUMER_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Keys rotate roughly every few weeks; a day-old copy is still current. */
const KEYS_MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** An unknown kid forces a refetch, but not more than once per window. */
const FORCED_REFRESH_MIN_INTERVAL_MS = 5 * 60 * 1000;

interface Jwk {
  kid?: string;
  kty?: string;
  use?: string;
  n?: string;
  e?: string;
}

let keyCache: { keys: Map<string, KeyObject>; fetchedAt: number } | null = null;
let lastForcedRefresh = 0;
let inflight: Promise<Map<string, KeyObject>> | null = null;

async function fetchKeys(): Promise<Map<string, KeyObject>> {
  // One fetch at a time: a burst of sign-ins after a key rotation should not
  // become a burst of requests to Microsoft.
  inflight ??= (async () => {
    try {
      const response = await fetch(JWKS_URL, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`JWKS responded ${response.status}`);
      const body = (await response.json()) as { keys?: Jwk[] };
      const keys = new Map<string, KeyObject>();
      for (const jwk of body.keys ?? []) {
        if (!jwk.kid || jwk.kty !== "RSA" || !jwk.n || !jwk.e) continue;
        if (jwk.use && jwk.use !== "sig") continue;
        keys.set(jwk.kid, createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" }));
      }
      if (keys.size === 0) throw new Error("JWKS contained no usable keys");
      keyCache = { keys, fetchedAt: Date.now() };
      return keys;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function signingKey(kid: string): Promise<KeyObject | undefined> {
  const fresh = keyCache && Date.now() - keyCache.fetchedAt < KEYS_MAX_AGE_MS;
  if (fresh) {
    const cached = keyCache!.keys.get(kid);
    if (cached) return cached;
    // A kid we have not seen usually means Microsoft rotated keys since our
    // last fetch, so look again, within reason.
    if (Date.now() - lastForcedRefresh < FORCED_REFRESH_MIN_INTERVAL_MS) return undefined;
    lastForcedRefresh = Date.now();
  }
  try {
    return (await fetchKeys()).get(kid);
  } catch (error) {
    logger.error({ error }, "Could not fetch Microsoft signing keys");
    // A stale copy beats refusing everyone while Microsoft's endpoint is down.
    return keyCache?.keys.get(kid);
  }
}

export interface MicrosoftProfile {
  /** `tid:oid`: stable for the account across app registrations, unlike the pairwise `sub`. */
  providerUserId: string;
  email: string;
  displayName: string;
  tenantId: string;
}

interface MicrosoftIdTokenClaims {
  iss?: string;
  tid?: string;
  oid?: string;
  sub?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
  xms_edov?: boolean | string;
}

function invalid(message = "Invalid Microsoft credential"): AppError {
  return new AppError(message, 401, ErrorCodes.TOKEN_INVALID);
}

export async function verifyMicrosoftIdToken(idToken: string): Promise<MicrosoftProfile> {
  const clientId = env.MICROSOFT_SIGNIN_CLIENT_ID;
  if (!clientId) {
    throw new AppError("Microsoft login is not configured", 500, ErrorCodes.INTERNAL_ERROR);
  }

  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded && typeof decoded === "object" ? decoded.header.kid : undefined;
  if (!kid || decoded?.header.alg !== "RS256") throw invalid();

  const key = await signingKey(kid);
  if (!key) throw invalid();

  let claims: MicrosoftIdTokenClaims;
  try {
    claims = jwt.verify(idToken, key, {
      algorithms: ["RS256"],
      audience: clientId,
      clockTolerance: 60,
    }) as MicrosoftIdTokenClaims;
  } catch {
    throw invalid();
  }

  // The v2.0 issuer embeds the tenant, so it is checked against the token's
  // own tid rather than a fixed string (the app is multi-tenant).
  const tenantId = claims.tid;
  if (!tenantId || !GUID.test(tenantId) || claims.iss !== `https://login.microsoftonline.com/${tenantId}/v2.0`) {
    throw invalid();
  }

  const allowedTenants = env.MICROSOFT_SIGNIN_ALLOWED_TENANTS?.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (allowedTenants?.length && !allowedTenants.includes(tenantId.toLowerCase())) {
    throw new AppError("This Microsoft account's organisation is not permitted", 403, ErrorCodes.FORBIDDEN);
  }

  const personal = tenantId.toLowerCase() === CONSUMER_TENANT_ID;
  // Personal accounts often omit `email`; their sign-in name is the address
  // Microsoft verified when the account was created. Work and school accounts
  // must carry `email` and Microsoft's assurance that its domain is verified.
  const candidate = (claims.email ?? (personal ? claims.preferred_username : undefined))?.trim().toLowerCase();
  const domainVerified = claims.xms_edov === true || claims.xms_edov === "1" || claims.xms_edov === "true";

  if (!candidate || !EMAIL.test(candidate)) {
    throw new AppError(
      "Your Microsoft account did not share an email address. Sign in with your email and password instead.",
      401,
      ErrorCodes.EMAIL_NOT_VERIFIED
    );
  }
  if (!personal && !domainVerified) {
    throw new AppError(
      "Your organisation has not verified the email address on this Microsoft account. Sign in with your email and password instead.",
      401,
      ErrorCodes.EMAIL_NOT_VERIFIED
    );
  }

  const objectId = claims.oid ?? claims.sub;
  if (!objectId) throw invalid("Microsoft credential is missing required claims");

  return {
    providerUserId: `${tenantId}:${objectId}`.toLowerCase(),
    email: candidate,
    displayName: claims.name?.trim() || candidate.split("@")[0]!,
    tenantId,
  };
}

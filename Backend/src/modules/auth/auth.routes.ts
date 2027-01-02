import { Router, type Request, type Response, type NextFunction } from "express";
import {
  authenticate,
  crossTenantScope,
  loginRateLimit,
  refreshRateLimit,
  registerRateLimit,
  tenantContext,
  validate,
  passwordResetRateLimit
} from "../../common/middleware/index.js";
import {
  loginSchema,
  changePasswordSchema,
  mfaCodeSchema,
  stepUpSchema,
  createWorkspaceSchema,
  joinWorkspaceSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  selectWorkspaceSchema,
  googleLoginSchema,
  microsoftLoginSchema,
} from "./auth.schema.js";
import * as authController from "./auth.controller.js";
import { verifyOtpSchema } from "./otp.schema.js";
import { requireFlag } from "../../common/flags/index.js";
import { env } from "../../config/env.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { ssoExchangeSchema } from "../service/sso.schema.js";
import * as ssoController from "../service/sso.controller.js";

/** The SSO exchange exists only while the service API is enabled; dark otherwise. */
function requireServiceApi(_req: Request, _res: Response, next: NextFunction): void {
  if (!env.SERVICE_API_ENABLED) {
    next(new AppError("Not found", 404, ErrorCodes.NOT_FOUND));
    return;
  }
  next();
}

const authRouter = Router();

/**
 * Signing in is not a tenant-scoped operation: it is what decides which
 * workspace you are in. It still writes audit rows — a failed sign-in, an MFA
 * challenge — and those rows name a tenant the request has not been bound to
 * yet, so the row-level policies need to be told this path crosses the
 * boundary (AC-004). Routes further down that do establish a tenant context
 * narrow it again themselves.
 */
authRouter.use(crossTenantScope);

authRouter.post(
  "/register",
  registerRateLimit,
  validate(registerSchema),
  authController.register
);

// No `authenticate`/`tenantContext` here: the caller has a pending token,
// not an access token, and there is no tenant yet for tenantContext to
// resolve. Auth is handled inside authService.createWorkspace. Reuses
// registerRateLimit since this is still part of the signup funnel.
authRouter.post(
  "/create-workspace",
  registerRateLimit,
  validate(createWorkspaceSchema),
  authController.createWorkspace
);

// Same pending-token auth as /create-workspace: the caller just verified
// their email and is joining an invited workspace instead of creating one.
authRouter.post(
  "/join-workspace",
  registerRateLimit,
  validate(joinWorkspaceSchema),
  authController.joinWorkspace
);

authRouter.post(
  "/verify-otp",
  registerRateLimit,
  validate(verifyOtpSchema),
  authController.verifyOtp
);

authRouter.post(
  "/resend-otp",
  registerRateLimit,
  authController.resendOtp
);

authRouter.post(
  "/select-workspace",
  loginRateLimit,
  validate(selectWorkspaceSchema),
  authController.selectWorkspace
);

authRouter.post("/login", loginRateLimit, validate(loginSchema), authController.login);

// SSO exchange for the ZoikoDomains integration: a one-time ticket, minted by
// the service API, is swapped here for a MEMBER webmail session. Rate-limited
// like a sign-in because it issues one. Dark unless the service API is enabled.
authRouter.post(
  "/sso/exchange",
  requireServiceApi,
  loginRateLimit,
  validate(ssoExchangeSchema),
  ssoController.exchange
);

// Google sign-in, in one step: selecting an account lands the user in their
// own workspace. Google has already verified the address and asserts it in a
// signed token, so a second emailed code proves nothing the ID token has not
// already established — it only adds a screen between the account chooser and
// the mailbox.
//
// A two-step variant of this used to own the path, with /google/verify-otp
// and /google/resend-otp behind it. It is deleted rather than left unrouted,
// because its verify step accepted any pending token and minted a session
// from an EMAIL_VERIFICATION code — the same purpose register() issues — so a
// registration pending token plus its own emailed code could have been
// exchanged for a session. Recoverable from history if the code step is ever
// wanted back; it should not be revived as it was.
authRouter.post(
  "/google",
  loginRateLimit,
  requireFlag("google_login_enabled"),
  validate(googleLoginSchema),
  authController.loginWithGoogle
);

// "Continue with Microsoft". The browser completes the authorization-code +
// PKCE exchange with Microsoft itself and posts the resulting ID token here;
// microsoft.verifier.ts decides whether to believe it. Off until an Entra app
// is registered (FLAG_MICROSOFT_LOGIN_ENABLED + MICROSOFT_SIGNIN_CLIENT_ID).
authRouter.post(
  "/microsoft",
  loginRateLimit,
  requireFlag("microsoft_login_enabled"),
  validate(microsoftLoginSchema),
  authController.loginWithMicrosoft
);

authRouter.post("/forgot-password", passwordResetRateLimit, validate(forgotPasswordSchema), authController.forgotPassword);
authRouter.post("/reset-password", passwordResetRateLimit, validate(resetPasswordSchema), authController.resetPassword);

authRouter.post(
  "/refresh",
  refreshRateLimit,
  validate(refreshSchema),
  authController.refresh
);

authRouter.post(
  "/logout",
  validate(logoutSchema),
  authController.logout
);

authRouter.get(
  "/me",
  authenticate,
  tenantContext,
  authController.me
);

authRouter.post(
  "/change-password",
  authenticate,
  tenantContext,
  validate(changePasswordSchema),
  authController.changePassword
);

// Rate-limited like a login, because it is one: an unlimited step-up
// endpoint is a password oracle behind an authenticated session.
authRouter.post(
  "/step-up",
  loginRateLimit,
  authenticate,
  tenantContext,
  validate(stepUpSchema),
  authController.stepUp
);

authRouter.post(
  "/logout-all",
  authenticate,
  tenantContext,
  authController.logoutAll
);

/* ── multi-factor authentication — AC-002 ──────────────────────────────── */

/**
 * Answering a challenge is a sign-in, so it is rate-limited like one: six
 * digits is a small space, and the challenge is already reachable with only a
 * password.
 */
authRouter.post(
  "/mfa/challenge/verify",
  loginRateLimit,
  validate(mfaCodeSchema),
  authController.mfaChallengeVerify
);
authRouter.post("/mfa/challenge/enroll", loginRateLimit, authController.mfaChallengeEnrol);
authRouter.post(
  "/mfa/challenge/confirm",
  loginRateLimit,
  validate(mfaCodeSchema),
  authController.mfaChallengeConfirm
);

authRouter.get("/mfa", authenticate, tenantContext, authController.mfaStatus);
authRouter.post("/mfa/enroll", authenticate, tenantContext, authController.mfaEnrol);
authRouter.post(
  "/mfa/confirm",
  authenticate,
  tenantContext,
  validate(mfaCodeSchema),
  authController.mfaConfirm
);
authRouter.post(
  "/mfa/disable",
  loginRateLimit,
  authenticate,
  tenantContext,
  validate(mfaCodeSchema),
  authController.mfaDisable
);
authRouter.post(
  "/mfa/recovery-codes",
  loginRateLimit,
  authenticate,
  tenantContext,
  validate(mfaCodeSchema),
  authController.mfaRegenerateRecoveryCodes
);

export { authRouter };
import jwt from "jsonwebtoken";
import type { Request } from "express";
import { v4 as uuidv4 } from "uuid";
import { Prisma, type MembershipRole, type PlatformRole } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { hashPassword, verifyPassword } from "../../common/utils/password.js";
import { hashToken } from "../../common/utils/tokenHash.js";
import { RevokedReason, revokedDeliberately } from "../../common/auth/sessions.js";
import { sseManager } from "../../common/sse/sse.manager.js";
import {
  actingRole,
  consoleAuthorized,
  consoleWorkspaceAuthorized,
  memberWorkspaceAuthorized,
  signInWorkspace,
  workspaceAccessRemovedMessage,
} from "../../common/utils/workspaceScope.js";
import type {
  AccessTokenPayload,
  MfaChallengeTokenPayload,
  PendingTokenPayload,
  PlatformTokenPayload,
  RefreshTokenPayload,
  SelectionTokenPayload,
  SignInIntent,
  StepUpTokenPayload,
  WorkspaceScope,
} from "../../common/types/jwt.js";
import { auditService } from "../audit/audit.service.js";
import { securityAlertService } from "../security-alert/security-alert.service.js";
// import { mfaService, roleRequiresMfa } from "./mfa.service.js";
import { mfaEnforcementEnabled, mfaService, roleRequiresMfa } from "./mfa.service.js";
import { membershipRepository } from "../membership/membership.repository.js";
import type { MembershipWithRelations } from "../membership/membership.repository.js";
import { userRepository } from "../user/user.repository.js";
import { tenantService } from "../tenant/tenant.service.js";
import { otpService } from "./otp.service.js";
import type { AuthState, PublicUser, WorkspaceOption } from "./auth.states.js";
import type { PendingInvitationSummary, VerifyOtpResponse } from "./auth.types.js";
import { verifyGoogleIdToken } from "./google.verifier.js";
import { verifyMicrosoftIdToken } from "./microsoft.verifier.js";
import type {
  LoginInput,
  LogoutInput,
  ChangePasswordInput,
  CreateWorkspaceInput,
  RefreshInput,
  RegisterInput,
  ForgotPasswordInput,
  ResetPasswordInput,
  SelectWorkspaceInput,
  GoogleLoginInput,
  MicrosoftLoginInput,
} from "./auth.schema.js";
import {
  AuditEventTypes,
  SYSTEM_TENANT_ID,
} from "./auth.types.js";
import type {
  AuthSessionResponse,
  JoinWorkspaceInput,
  RegisterResponse,
} from "./auth.types.js";
import { isMailboxAddress } from "../membership/address-claims.js";

interface RequestContext {
  requestId?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const membershipRoles = new Set<MembershipRole>([
  "OWNER",
  "ADMIN",
  "MEMBER",
  "SUPPORT",
]);

// Short-lived: only needs to survive the gap between /register and
// /create-workspace (and, from Phase 3, /verify-otp / /resend-otp).
const PENDING_TOKEN_EXPIRES_IN = "12h";

function isRefreshTokenPayload(value: unknown): value is RefreshTokenPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.sub === "string" &&
    typeof payload.tenantId === "string" &&
    typeof payload.membershipId === "string" &&
    typeof payload.role === "string" &&
    membershipRoles.has(payload.role as MembershipRole) &&
    payload.type === "refresh" &&
    typeof payload.jti === "string"
  );
}

function isPendingTokenPayload(value: unknown): value is PendingTokenPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.sub === "string" && payload.type === "pending";
}

function isSelectionTokenPayload(value: unknown): value is SelectionTokenPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.sub === "string" &&
    payload.type === "selection" &&
    // Required, not optional: a token minted before single-use enforcement
    // has no jti and so could not be spent. Rejecting it sends that user
    // back through sign-in, which is the behaviour being enforced anyway.
    typeof payload.jti === "string"
  );
}

function parseDurationToMs(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration);
  if (!match) {
    throw new Error(`Invalid duration format: ${duration}`);
  }

  const value = Number(match[1]);
  const unit = match[2];
  const multipliers: Record<string, number> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };

  return value * multipliers[unit]!;
}

/**
 * The console a sign-in opens: the one the role implies.
 *
 * Both password and Google sign-in resolve to the same console, so the same
 * person lands on the same dashboard however they signed in. A workspace
 * selection or a refresh carries the bound scope forward rather than
 * re-deriving it, keeping the session attached to the console it opened for.
 */
export function workspaceScopeForRole(role: MembershipRole): WorkspaceScope {
  return role;
}

/**
 * The account a sign-in identifier names: the account's own email, or the
 * address of a personal mailbox it owns.
 *
 * Both have to work. An admin creates management@temveris.com for a person
 * whose account email is their own (say a gmail address), sets its password
 * on the Mailboxes page, and hands over "management@temveris.com + password".
 * Looking up accounts by email alone rejected that as an unknown email before
 * the password was ever checked, so a correctly saved password read as
 * "invalid credentials". The mailbox address now resolves to its owner.
 *
 * Mailbox addresses are unique per workspace, not globally, so an address
 * owned by different people in different workspaces names nobody and is
 * refused like an unknown email. When it resolves through exactly one
 * mailbox, that mailbox's workspace is returned so the sign-in opens there.
 * Shared mailboxes have no owner and never sign anyone in.
 */
async function findSignInAccount(
  identifier: string
): Promise<{ user: NonNullable<Awaited<ReturnType<typeof userRepository.findByEmail>>>; tenantId?: string } | null> {
  const byEmail = await userRepository.findByEmail(identifier);
  if (byEmail) return { user: byEmail };

  const mailboxes = await prisma.mailbox.findMany({
    where: {
      address: { equals: identifier, mode: "insensitive" },
      membershipId: { not: null },
      membership: { status: { not: "REMOVED" } },
    },
    select: { tenantId: true, membership: { select: { userId: true } } },
  });
  const owners = new Set(mailboxes.map((mailbox) => mailbox.membership!.userId));
  if (owners.size !== 1) return null;
  const owner = await userRepository.findById([...owners][0]!);
  if (!owner) return null;
  return { user: owner, tenantId: mailboxes.length === 1 ? mailboxes[0]!.tenantId : undefined };
}

/** The workspaces an admin assigned to this person's mailbox; null when they have none. */
async function mailboxWorkspacesFor(
  membershipId: string,
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<MembershipRole[] | null> {
  const mailbox = await tx.mailbox.findUnique({
    where: { membershipId },
    select: { workspaces: true },
  });
  return mailbox?.workspaces ?? null;
}

/**
 * The workspace a sign-in opens for this membership, or null when it may open
 * none: Member only from the Member login, the role's console only from the
 * admin login, and for a request naming neither the role's console if the
 * admin's Workspace Access setting authorises it, then Member. See
 * signInWorkspace.
 */
async function sessionWorkspaceFor(
  membership: { id: string; role: MembershipRole },
  requested?: SignInIntent,
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<WorkspaceScope | null> {
  return signInWorkspace(membership.role, await mailboxWorkspacesFor(membership.id, tx), requested);
}

/**
 * Refusals for the Member sign-in (the main /login page). Worded for the
 * person at the keyboard: what is missing and where to go instead. A 403, not
 * a 401: the credentials were right, the account just may not open this.
 */
function memberAccessDenied(reason: "no_member_access" | "no_workspace" | "staff" | "no_account", provider?: string): AppError {
  const message = {
    no_member_access:
      "This account doesn't have access to the Member workspace. Ask your workspace administrator to enable it. Owners and admins can sign in to their console from the admin sign-in page.",
    no_workspace:
      "This account isn't a member of any Zoiko Mail workspace yet. Ask your workspace administrator for an invitation.",
    staff: "Zoiko staff accounts can't sign in to the Member workspace. Use the staff sign-in instead.",
    no_account: `No Zoiko Mail account uses this ${provider ?? "provider"} address. Ask your workspace administrator for an invitation, or sign in with your email and password.`,
  }[reason];
  return new AppError(message, 403, ErrorCodes.MEMBER_ACCESS_DENIED, { reason });
}

/**
 * Refusals for the admin sign-in (/login/admin). That page opens an Owner,
 * Admin or Support console and nothing else, so a person whose seats carry no
 * console, or whose console an admin unticked, is sent to the Member sign-in
 * rather than quietly dropped into their mailbox.
 */
function consoleAccessDenied(reason: "member_only" | "console_not_assigned"): AppError {
  const message = {
    member_only:
      "This account doesn't have access to an admin console. To open your mailbox, use the Member sign-in page instead.",
    console_not_assigned:
      "Your administrator hasn't given this account access to its admin console. To open your mailbox, use the Member sign-in page instead.",
  }[reason];
  return new AppError(message, 403, ErrorCodes.CONSOLE_ACCESS_DENIED, { reason });
}

/** Which console refusal fits a set of seats: Member-only, or consoles withheld. */
function consoleRefusalReason(roles: readonly MembershipRole[]): "member_only" | "console_not_assigned" {
  return roles.every((role) => role === "MEMBER") ? "member_only" : "console_not_assigned";
}

/** The console sign-in found no workspace the person may open. */
function noWorkspaceAuthorized(): AppError {
  return new AppError(
    "Your administrator hasn't given this account access to any workspace. Ask them to update your mailbox's workspace access.",
    403,
    ErrorCodes.WORKSPACE_ACCESS_NOT_ASSIGNED
  );
}

function buildAccessToken(
  membership: MembershipWithRelations,
  workspace: WorkspaceScope,
  sessionId: string
): string {
  const payload: AccessTokenPayload = {
    sub: membership.userId,
    tenantId: membership.tenantId,
    membershipId: membership.id,
    role: membership.role,
    platformRole: membership.user.platformRole,
    workspace,
    // AC-001. The refresh token's jti, so both halves of the pair name the
    // same session and an audit row can be tied to one sign-in.
    sid: sessionId,
    type: "access",
  };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

function buildRefreshToken(
  membership: MembershipWithRelations,
  workspace: WorkspaceScope,
  continueSessionId?: string,
  remember = false
): {
  token: string;
  jti: string;
  sessionId: string;
  expiresAt: Date;
} {
  const jti = uuidv4();
  // A rotation continues the session it replaced. Only a fresh sign-in starts
  // a new one, which is what makes "everything that happened in this session"
  // a question the audit log can answer.
  const sessionId = continueSessionId ?? jti;
  // "Remember me for 30 days". Each rotation re-issues with the same lifetime,
  // so a remembered session stays remembered while it is in use; an idle one
  // still ends when its last refresh token expires.
  const lifetime = refreshLifetime(remember);
  const payload: RefreshTokenPayload = {
    sub: membership.userId,
    tenantId: membership.tenantId,
    membershipId: membership.id,
    role: membership.role,
    // Carried so a refresh renews the same console rather than re-deriving
    // it from the role, which would promote a session whose role has since
    // been reduced.
    workspace,
    sid: sessionId,
    ...(remember ? { remember: true } : {}),
    type: "refresh",
    jti,
  };

  const token = jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    expiresIn: lifetime as jwt.SignOptions["expiresIn"],
  });

  const expiresAt = new Date(Date.now() + parseDurationToMs(lifetime));

  return { token, jti, sessionId, expiresAt };
}

function refreshLifetime(remember: boolean): string {
  return remember ? env.JWT_REFRESH_REMEMBER_EXPIRES_IN : env.JWT_REFRESH_EXPIRES_IN;
}

/**
 * Signed with the same secret as access tokens, but never confusable with
 * one: isPendingTokenPayload requires `type === "pending"`, and access
 * tokens always carry `type: "access"`. Kept on the same secret so we're
 * not managing a third JWT secret for a token this narrow in scope.
 */
function buildPendingToken(
  userId: string,
  workspace?: SignInIntent
): {
  token: string;
  expiresIn: string;
} {
  const payload: PendingTokenPayload = {
    sub: userId,
    type: "pending",
    ...(workspace === "MEMBER" || workspace === "CONSOLE" ? { workspace } : {}),
  };

  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: PENDING_TOKEN_EXPIRES_IN,
  });

  return { token, expiresIn: PENDING_TOKEN_EXPIRES_IN };
}

/**
 * Issued during login when the user needs to pick a workspace. Short-lived
 * (15 min) — enough time to show the picker and click. Only /auth/select-
 * workspace accepts it, so leakage is bounded to swapping workspaces on
 * an account the attacker already has *some* way to hit login for.
 */
const SELECTION_TOKEN_EXPIRES_IN = "15m";

function buildSelectionToken(userId: string, workspace?: SignInIntent, remember = false): {
  token: string;
  expiresIn: string;
} {
  const payload: SelectionTokenPayload = {
    sub: userId,
    type: "selection",
    jti: uuidv4(),
    ...(workspace === "MEMBER" || workspace === "CONSOLE" ? { workspace } : {}),
    ...(remember ? { remember: true } : {}),
  };

  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: SELECTION_TOKEN_EXPIRES_IN,
  });

  return { token, expiresIn: SELECTION_TOKEN_EXPIRES_IN };
}

/**
 * Phase 4 (staff): a platform-scoped session token for Support / Super-admin.
 * Access-only for now — no refresh counterpart, because RefreshToken.tenantId
 * is required and a staff session has no tenant to point at.
 */
function buildPlatformToken(
  userId: string,
  platformRole: Exclude<PlatformRole, "NONE">
): { token: string; expiresIn: string } {
  const payload: PlatformTokenPayload = {
    sub: userId,
    platformRole,
    type: "platform",
  };

  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });

  return { token, expiresIn: env.JWT_ACCESS_EXPIRES_IN };
}

/**
 * The window a second factor must be answered in.
 *
 * Long enough to open an authenticator app or find a recovery code, short
 * enough that a token intercepted after a password check is not a standing
 * invitation.
 */
const MFA_CHALLENGE_EXPIRES_IN = "10m";

/**
 * Issued when a privileged sign-in still owes its second factor — AC-002.
 *
 * The intent travels inside the token so answering the challenge mints
 * exactly the session the password earned. Putting it in the token rather
 * than re-deriving it on the second call also closes a subtle hole: the
 * account cannot be promoted between the two requests and have the challenge
 * hand back more than it was issued for.
 */
function buildMfaChallengeToken(
  userId: string,
  intent: MfaChallengeTokenPayload["intent"],
  enrolment: boolean,
  remember = false
): { token: string; expiresIn: string } {
  const payload: MfaChallengeTokenPayload = {
    sub: userId,
    type: "mfa",
    jti: uuidv4(),
    enrolment,
    intent,
    ...(remember ? { remember: true } : {}),
  };
  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: MFA_CHALLENGE_EXPIRES_IN,
  });
  return { token, expiresIn: MFA_CHALLENGE_EXPIRES_IN };
}

/**
 * Decode a challenge token, or refuse.
 *
 * Every failure reads the same to the caller — expired, forged, or an access
 * token presented in its place — because the difference is only useful to
 * somebody probing.
 */
export function readMfaChallengeToken(token: string): MfaChallengeTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as MfaChallengeTokenPayload;
    if (decoded.type !== "mfa") throw new Error("wrong token type");
    return decoded;
  } catch {
    throw new AppError(
      "This verification session has expired. Sign in again.",
      401,
      ErrorCodes.TOKEN_INVALID
    );
  }
}

/**
 * Proof of a fresh password check, for the high-risk actions in Security §5.
 *
 * Bound to the tenant as well as the user: stepping up in one workspace must
 * not authorise a destructive action in another, and a session can only act
 * in one workspace at a time anyway.
 */
function buildStepUpToken(userId: string, tenantId: string): { token: string; expiresIn: string } {
  const payload: StepUpTokenPayload = {
    sub: userId,
    tenantId,
    type: "step-up",
    jti: uuidv4(),
  };
  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.STEP_UP_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
  return { token, expiresIn: env.STEP_UP_EXPIRES_IN };
}

/**
 * True when the header carries a live step-up for this exact user and tenant.
 *
 * Verification failures are all treated the same way — expired, forged,
 * belonging to someone else — because the caller has nothing useful to do
 * with the distinction and it would tell an attacker which part they got
 * right.
 */
export function verifyStepUpToken(
  token: string | undefined,
  userId: string,
  tenantId: string
): boolean {
  if (!token) return false;
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as StepUpTokenPayload;
    return decoded.type === "step-up" && decoded.sub === userId && decoded.tenantId === tenantId;
  } catch {
    return false;
  }
}

/**
 * The last gate before a second factor turns into a session.
 *
 * Both MFA completion paths need it and only one had it. Verifying an existing
 * authenticator refused a non-ACTIVE account; enrolling a new one checked the
 * membership and never looked at the account, so the same person could sign in
 * by enrolling and then be refused ever after by the path they would use next
 * time. An admin invited before joinWorkspace learned to promote INVITED
 * accounts hit exactly that: in once, then "This account cannot sign in"
 * forever, with a working password and a working authenticator.
 *
 * The permissive half was the wrong half, so the strict check now covers both.
 *
 * The message names the status. By this point the caller has proved a password
 * and a second factor, so they are the account holder and telling them why
 * costs nothing — while "cannot sign in" with no reason cost a day of
 * guessing. Each status also says who can resolve it, because none of them is
 * something the person reading it can fix alone.
 */
function assertAccountCanSignIn(
  user: { status: string } | null
): asserts user is NonNullable<typeof user> {
  if (!user) {
    throw new AppError("Account not found", 401, ErrorCodes.UNAUTHORIZED);
  }
  if (user.status === "ACTIVE") return;

  const REASON: Record<string, string> = {
    INVITED:
      "This account has not finished accepting its invitation. Ask a workspace administrator to remove and re-invite you.",
    PENDING_VERIFICATION:
      "This account has not verified its email address yet. Sign in again to be sent a new code.",
    SUSPENDED:
      "This account is suspended. A workspace owner or administrator can restore it.",
    DISABLED: "This account has been disabled and can no longer sign in.",
  };
  throw new AppError(
    REASON[user.status] ?? `This account cannot sign in (status: ${user.status}).`,
    403,
    ErrorCodes.FORBIDDEN
  );
}

function toWorkspaceOption(m: MembershipWithRelations): WorkspaceOption {
  return {
    id: m.tenant.id,
    name: m.tenant.name,
    planCode: m.tenant.planCode,
    role: m.role,
    membershipId: m.id,
    membershipStatus: m.status,
    tenantStatus: m.tenant.status,
    selectable: m.status === "ACTIVE" && m.tenant.status === "ACTIVE",
  };
}

/**
 * What a session is, as far as anyone looking at it later is concerned.
 *
 * The columns behind this exist — 20260917010000 added them — but the merge
 * that dropped the sessions screen also dropped every write to them, so
 * every refresh row was an anonymous one. That is what made new-device
 * detection impossible: `recordNewDeviceLogin` recognises a device by the
 * user agent on a prior refresh row, and there were none to recognise.
 */
export interface SessionDeviceMetadata {
  deviceLabel?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

async function persistRefreshToken(
  membership: MembershipWithRelations,
  refreshToken: string,
  expiresAt: Date,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
  device?: SessionDeviceMetadata,
  sessionId?: string
): Promise<void> {
  await tx.refreshToken.create({
    data: {
      userId: membership.userId,
      tenantId: membership.tenantId,
      tokenHash: hashToken(refreshToken),
      expiresAt,
      // The session both tokens name; every request is checked against it.
      sessionId: sessionId ?? null,
      deviceLabel: device?.deviceLabel ?? null,
      ipAddress: device?.ipAddress ?? null,
      userAgent: device?.userAgent ?? null,
    },
  });
}

/**
 * Claims one workspace for this account and ends every session for any other.
 *
 * A user with two memberships gets one live session, not two: switching
 * workspace means signing in again. Two things are needed for that, because
 * the two token kinds fail differently.
 *
 * Refresh tokens are rows, so the other workspace's are revoked here and its
 * sessions cannot be renewed. Access tokens are stateless and stay
 * cryptographically valid until they expire, so revocation alone would leave
 * the old workspace usable for up to JWT_ACCESS_EXPIRES_IN. activeTenantId is
 * what closes that: tenantContext reads it on every request and refuses a
 * token minted for anything else.
 */
async function claimActiveWorkspace(
  membership: MembershipWithRelations,
  tx: Prisma.TransactionClient | typeof prisma
): Promise<void> {
  await tx.appUser.update({
    where: { id: membership.userId },
    data: { activeTenantId: membership.tenantId },
  });

  await tx.refreshToken.updateMany({
    where: {
      userId: membership.userId,
      tenantId: { not: membership.tenantId },
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
}

/**
 * Gives up the workspace claim, which is what makes signing out immediate.
 *
 * Revoking refresh tokens alone does not end a session: the access token in
 * the tab stays cryptographically valid until it expires, so without this a
 * signed-out token would keep working for up to JWT_ACCESS_EXPIRES_IN.
 * Clearing the claim makes tenantContext reject it on the very next request.
 *
 * Scoped to the tenant being left, so this cannot clear a claim that a newer
 * sign-in has already moved to another workspace.
 */
async function releaseActiveWorkspace(
  userId: string,
  tenantId: string,
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<void> {
  await tx.appUser.updateMany({
    where: { id: userId, activeTenantId: tenantId },
    data: { activeTenantId: null },
  });
}

// Exported so the SSO exchange (service integration) can mint a session for a
// mailbox owner it has already authorized, exactly as login does. The function
// is unchanged; only its visibility is.
export async function issueSession(
  membership: MembershipWithRelations,
  workspace: WorkspaceScope,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
  continueSessionId?: string,
  device?: SessionDeviceMetadata,
  remember = false
): Promise<AuthSessionResponse> {
  // The refresh token is minted first because it decides the session id,
  // which the access token then carries (AC-001).
  const refresh = buildRefreshToken(membership, workspace, continueSessionId, remember);
  const accessToken = buildAccessToken(membership, workspace, refresh.sessionId);

  await persistRefreshToken(membership, refresh.token, refresh.expiresAt, tx, device, refresh.sessionId);
  // After the new token is stored, so a failure here cannot leave the account
  // pointing at a workspace it holds no session for.
  await claimActiveWorkspace(membership, tx);

  const platformRole = membership.user.platformRole;
  const isSupportStaff = platformRole === "SUPPORT" || platformRole === "SUPER_ADMIN";

  return {
    accessToken,
    refreshToken: refresh.token,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    user: {
      id: membership.user.id,
      email: membership.user.email,
      displayName: membership.user.displayName,
      platformRole,
      platformAccess: {
        isSupportStaff,
        scope: isSupportStaff ? "PLATFORM" : "NONE",
        status: isSupportStaff ? "ACTIVE" : "NONE",
        expiresAt: null,
      },
    },
    tenant: {
      id: membership.tenant.id,
      name: membership.tenant.name,
      planCode: membership.tenant.planCode,
    },
    membership: {
      id: membership.id,
      // The acting role, not the membership's maximum. The client routes on
      // this, so a demoted member reports their live role rather than the one
      // their session was minted under.
      role: actingRole(membership.role, workspace) ?? membership.role,
    },
    workspace,
  };
}

/**
 * Ensures the sentinel "System" tenant row exists. AuditEvent.tenantId is
 * a required FK, so any audit entry recorded before a real tenant exists
 * (registration, pre-membership login failures) needs somewhere to point.
 */
async function ensureSystemTenant(): Promise<void> {
  await prisma.tenant.upsert({
    where: { id: SYSTEM_TENANT_ID },
    update: {},
    create: {
      id: SYSTEM_TENANT_ID,
      name: "System",
      status: "ACTIVE",
      planCode: "system",
    },
  });
}

/**
 * A device name a person will recognise in their sessions list.
 *
 * Deliberately coarse. The point is to let somebody say "that Windows
 * Chrome was not me" — a precise fingerprint would be both worse at that
 * and more to store about them than the feature needs.
 */
function labelForUserAgent(userAgent?: string | null): string {
  const ua = (userAgent ?? "").toLowerCase();
  const platform =
    ua.includes("iphone") || ua.includes("ipad")
      ? "iOS"
      : ua.includes("android")
        ? "Android"
        : ua.includes("windows") || ua.includes("win32")
          ? "Windows"
          : ua.includes("mac os")
            ? "macOS"
            : ua.includes("linux")
              ? "Linux"
              : "";
  const browser =
    ua.includes("edg/")
      ? "Edge"
      : ua.includes("opr/") || ua.includes("opera")
        ? "Opera"
        : ua.includes("firefox")
          ? "Firefox"
          : ua.includes("chrome")
            ? "Chrome"
            : ua.includes("safari")
              ? "Safari"
              : "";
  if (platform && browser) return `${platform} · ${browser}`;
  if (platform) return platform;
  if (browser) return browser;
  return "Unknown device";
}

/**
 * The platform half of an AuthUserSummary for somebody who has no platform
 * session — which is everyone at registration and at OTP verification,
 * since both happen before any workspace or staff role is in play.
 *
 * PR #38 widened AuthUserSummary with these two fields and filled them in
 * at the staff paths but not at these, which is half of why main stopped
 * compiling. Written once here so the next state to be added has an
 * obvious thing to reach for.
 */
const NO_PLATFORM_ACCESS = {
  platformRole: "NONE",
  platformAccess: {
    isSupportStaff: false,
    scope: "NONE",
    status: "NONE",
    expiresAt: null,
  },
} as const;

export class AuthService {
  /**
   * Identity-only. Creates the AppUser (status: PENDING_VERIFICATION) and
   * returns a short-lived pending token — no tenant, no membership, no
   * session, since none exist yet. Workspace creation is a separate step
   * (see createWorkspace).
   */
  async register(
    input: RegisterInput,
    context: RequestContext
  ): Promise<RegisterResponse> {
    const existingUser = await userRepository.findByEmail(input.email);

    // Status INVITED marks a placeholder identity created when someone was
    // invited before signing up. Registering claims it — the invitee sets
    // their own password here, then joins the inviting workspace after
    // email verification (see joinWorkspace). Any other existing account
    // is a real registration conflict.
    const isClaimingInvite = existingUser?.status === "INVITED";
    if (existingUser && !isClaimingInvite) {
      throw new AppError(
        "Email is already registered",
        409,
        ErrorCodes.CONFLICT
      );
    }
    // A mailbox address is set up only from the setup link its administrator
    // issues. Registering here would overwrite the waiting account's password
    // and send its verification code to a mailbox nobody can open yet — so
    // anyone could lock the real person out just by knowing the address.
    if (isClaimingInvite && (await isMailboxAddress(input.email))) {
      throw new AppError(
        "This address is set up by its organisation's administrator. Use the setup link they gave you.",
        409,
        ErrorCodes.CONFLICT,
        { reason: "SETUP_LINK_REQUIRED" }
      );
    }

    const passwordHash = await hashPassword(input.password);

    let otpCode = "";
    const user = await prisma.$transaction(async (tx) => {
      const u = await tx.appUser.upsert({
        where: { email: input.email },
        update: {
          passwordHash,
          displayName: input.displayName,
          status: "PENDING_VERIFICATION",
        },
        create: {
          email: input.email,
          passwordHash,
          displayName: input.displayName,
          status: "PENDING_VERIFICATION",
        },
      });

      await ensureSystemTenant();
      await auditService.record(
        {
          tenantId: SYSTEM_TENANT_ID,
          actorUserId: u.id,
          eventType: AuditEventTypes.USER_REGISTERED,
          targetType: "AppUser",
          targetId: u.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { email: u.email },
        },
        tx
      );

      const { code } = await otpService.issue(u.id, tx);
      otpCode = code;
      await auditService.record(
        {
          tenantId: SYSTEM_TENANT_ID,
          actorUserId: u.id,
          eventType: AuditEventTypes.OTP_SENT,
          targetType: "AppUser",
          targetId: u.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        tx
      );

      return u;
    });

    // Deliver the code only after the transaction has committed — a slow SMTP
    // connection must never hold a DB transaction open past its timeout.
    await otpService.sendOtpEmail(user.email, otpCode);

    const pending = buildPendingToken(user.id);

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        ...NO_PLATFORM_ACCESS,
      },
      pendingToken: pending.token,
      expiresIn: pending.expiresIn,
    };
  }

  /**
   * Second step of onboarding. Authenticates via the pending token from
   * register (not the normal authenticate/tenantContext middleware, since
   * there's no tenant to attach yet), creates the Tenant + OWNER
   * membership, then issues a full session exactly like login does.
   */
  /**
   * Returns an AuthState rather than a session, because the account this
   * creates is an Owner and AC-002 requires a second factor before an Owner
   * gets a session. Enrolling seconds after sign-up is a deliberate onboarding
   * cost: the alternative is a brand-new Owner holding an indefinitely
   * refreshable session that never passed the control, which would make
   * "enforced" mean "enforced from the second sign-in onwards".
   */
  async createWorkspace(
    input: CreateWorkspaceInput,
    pendingToken: string,
    context: RequestContext
  ): Promise<AuthState> {
    const userId = this.verifyPendingToken(pendingToken);

    const user = await userRepository.findById(userId);
    if (!user) {
      throw new AppError("Account not found", 401, ErrorCodes.UNAUTHORIZED);
    }

    // In non-production environments we allow workspace creation without email verification to simplify testing.
    if (!user.emailVerifiedAt && process.env.NODE_ENV === "production") {
      throw new AppError(
        "Email must be verified before creating a workspace",
        403,
        ErrorCodes.EMAIL_NOT_VERIFIED
      );
    }
    if (user.status !== "PENDING_VERIFICATION" && user.status !== "ACTIVE") {
      throw new AppError(
        "Account is not eligible to create a workspace",
        403,
        ErrorCodes.FORBIDDEN
      );
    }

    if (user.status === "PENDING_VERIFICATION") {
      await prisma.appUser.update({
        where: { id: user.id },
        data: { status: "ACTIVE", emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
      });
    }

    // findByUserId now returns every membership regardless of status, so
    // this check is a reliable "does this account already belong
    // somewhere" guard — including a reused pending token racing itself.
    const existingMemberships = await membershipRepository.findByUserId(
      user.id
    );
    if (existingMemberships.length > 0) {
      throw new AppError(
        existingMemberships.some((m) => m.status === "INVITED")
          ? "This account has a pending workspace invitation — accept it from your invitation email instead of creating a new workspace"
          : "This account already belongs to a workspace",
        409,
        ErrorCodes.CONFLICT
      );
    }

    const { tenantId } = await tenantService.createWorkspace(
      { tenantName: input.tenantName, planCode: input.planCode },
      user.id,
      context
    );

    const membershipWithRelations = await membershipRepository.findByUserAndTenant(
      user.id,
      tenantId
    );

    if (!membershipWithRelations) {
      throw new AppError(
        "Failed to establish membership after workspace creation",
        500,
        ErrorCodes.INTERNAL_ERROR
      );
    }

    const owner = await prisma.appUser.findUniqueOrThrow({ where: { id: userId } });
    const gate = await this.mfaGate(
      owner,
      { id: owner.id, email: owner.email, displayName: owner.displayName },
      toWorkspaceOption(membershipWithRelations),
      {
        kind: "tenant",
        tenantId: membershipWithRelations.tenantId,
        membershipId: membershipWithRelations.id,
        workspace: workspaceScopeForRole(membershipWithRelations.role),
      },
      membershipWithRelations.role,
      context
    );
    if (gate) return gate;

    return {
      state: "SIGNED_IN",
      session: await issueSession(
        membershipWithRelations,
        workspaceScopeForRole(membershipWithRelations.role),
        undefined,
        undefined,
        {
          deviceLabel: labelForUserAgent(context.userAgent),
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        }
      ),
    };
  }

  /**
   * Alternative end of onboarding for invited users: instead of creating a
   * workspace (→ OWNER), accept a pending invitation and join the existing
   * workspace under the invited role (ADMIN/MEMBER). Authenticated with the
   * same pending token as createWorkspace — there is no tenant session yet.
   * The whole accept+session runs in one transaction so tokens are only
   * issued when the acceptance actually commits.
   */
  /**
   * Also an AuthState: an invitation can be to an Admin or Owner seat, and
   * accepting one must not hand out a privileged session that skipped the
   * control every other privileged sign-in passes.
   */
  async joinWorkspace(
    input: JoinWorkspaceInput,
    pendingToken: string,
    context: RequestContext
  ): Promise<AuthState> {
    const pending = this.readPendingToken(pendingToken);
    const userId = pending.sub;
    // Member-only when the client asks, or when the invitation was found by a
    // Member sign-in (the claim rides in the pending token), so leaving the
    // field off the request cannot turn that flow into a console sign-in.
    const memberOnly = input.workspace === "MEMBER" || pending.workspace === "MEMBER";
    // The admin sign-in's counterpart: the join opens the role's console or
    // nothing. Member wins when both are claimed, as the narrower of the two.
    const consoleOnly = !memberOnly && (input.workspace === "CONSOLE" || pending.workspace === "CONSOLE");
    const intent: SignInIntent | undefined = memberOnly ? "MEMBER" : consoleOnly ? "CONSOLE" : undefined;

    const session = await prisma.$transaction(async (tx) => {
      const invitation = await tx.tenantMembership.findFirst({
        where: { id: input.membershipId, userId, status: "INVITED" },
        include: { tenant: true },
      });
      if (!invitation) {
        throw new AppError("Invitation not found", 404, ErrorCodes.NOT_FOUND);
      }
      if (
        !invitation.inviteExpiresAt ||
        invitation.inviteExpiresAt <= new Date()
      ) {
        throw new AppError(
          "Invitation has expired",
          410,
          ErrorCodes.INVITATION_EXPIRED
        );
      }
      if (invitation.tenant.status !== "ACTIVE") {
        throw new AppError(
          "Tenant is not active",
          403,
          ErrorCodes.FORBIDDEN
        );
      }

      const user = await tx.appUser.findUnique({ where: { id: userId } });
      if (!user) {
        throw new AppError("Account not found", 401, ErrorCodes.UNAUTHORIZED);
      }
      // The same rule createWorkspace applies. /auth/register hands out a
      // pending token before the emailed code is checked; without this, that
      // token could accept an invitation sent to an address its holder never
      // proved they own, and take the invitee's seat. otpService.verify sets
      // emailVerifiedAt, as does a Google or Microsoft sign-in that proved
      // the address, so every legitimate join already has it.
      if (!user.emailVerifiedAt && process.env.NODE_ENV === "production") {
        throw new AppError(
          "Verify your email address before accepting this invitation",
          403,
          ErrorCodes.EMAIL_NOT_VERIFIED
        );
      }
      // Same activation rule as createWorkspace: verifying the OTP plus a
      // successful join promotes a pending account to ACTIVE.
      //
      // INVITED belongs here as much as PENDING_VERIFICATION, and leaving it
      // out was a live defect rather than a tidy-up. createInvitation writes
      // an INVITED placeholder for an invitee with no account, so an account
      // reaching this line is far more likely to be INVITED than PENDING —
      // and every one of them left here with an ACTIVE membership, a valid
      // session, and an AppUser that tenantContext refuses on the very next
      // request as "User account is disabled". The workspace was unusable
      // from the moment it was joined.
      //
      // membership.service.acceptInvitation, the other half of this pair,
      // has always promoted INVITED and says why: accepting proves control
      // of the address. That reasoning does not change with the route taken
      // to accept, so the two agree now.
      if (user.status === "PENDING_VERIFICATION" || user.status === "INVITED") {
        await tx.appUser.update({
          where: { id: userId },
          data: {
            status: "ACTIVE",
            emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          },
        });
      }

      await tx.tenantMembership.update({
        where: { id: invitation.id },
        data: { status: "ACTIVE", inviteExpiresAt: null },
      });
      await auditService.record(
        {
          tenantId: invitation.tenantId,
          actorUserId: userId,
          eventType: "MEMBERSHIP_INVITATION_ACCEPTED",
          targetType: "TenantMembership",
          targetId: invitation.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        tx
      );

      const membershipWithRelations = await membershipRepository.findByUserAndTenant(
        userId,
        invitation.tenantId,
        tx
      );
      if (!membershipWithRelations) {
        throw new AppError(
          "Failed to establish membership after joining the workspace",
          500,
          ErrorCodes.INTERNAL_ERROR
        );
      }

      // An invited Admin whose mailbox was created Member-only joins in the
      // Member workspace, as a sign-in would put them; a join that started at
      // the Member sign-in joins in Member or not at all.
      const scope = await sessionWorkspaceFor(membershipWithRelations, intent, tx);
      if (!scope) {
        // The invitation is still accepted (committed below); only the
        // session is withheld, and the refusal is raised after the commit.
        return { membership: membershipWithRelations, session: null };
      }

      return {
        membership: membershipWithRelations,
        session: await issueSession(
          membershipWithRelations,
          scope,
          tx,
          undefined,
          {
            deviceLabel: labelForUserAgent(context.userAgent),
            ipAddress: context.ipAddress ?? null,
            userAgent: context.userAgent ?? null,
          }
        ),
      };
    });

    if (!session.session) {
      const joiner = session.membership.user;
      await this.recordSignInRefusal(
        joiner.id,
        joiner.email,
        memberOnly ? "member_join_no_member_access" : consoleOnly ? "console_join_no_console_access" : "join_workspace_not_authorised",
        context
      );
      if (memberOnly) throw memberAccessDenied("no_member_access");
      if (consoleOnly) throw consoleAccessDenied(consoleRefusalReason([session.membership.role]));
      throw noWorkspaceAuthorized();
    }
    const joined = { membership: session.membership, session: session.session };

    // Gated after the transaction, not inside it: the membership must be
    // committed either way — the invitation has been accepted — and only the
    // session it would have handed back is withheld.
    const joiner = await prisma.appUser.findUniqueOrThrow({ where: { id: userId } });
    const gate = await this.mfaGate(
      joiner,
      { id: joiner.id, email: joiner.email, displayName: joiner.displayName },
      toWorkspaceOption(joined.membership),
      {
        kind: "tenant",
        tenantId: joined.membership.tenantId,
        membershipId: joined.membership.id,
        workspace: joined.session.workspace,
      },
      joined.membership.role,
      context
    );
    if (gate) {
      // The session minted inside the transaction must not survive the gate.
      await prisma.refreshToken.updateMany({
        where: { userId, tenantId: joined.membership.tenantId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return gate;
    }

    return { state: "SIGNED_IN", session: joined.session };
  }

  /**
   * Phase 3: verify the email OTP for a pending user. On success the user is
   * promoted to ACTIVE with emailVerifiedAt set (inside otpService.verify),
   * and a refreshed pending token is returned so they can proceed to
   * createWorkspace or invitation acceptance.
   */
  async verifyEmailOtp(
    pendingToken: string,
    code: string,
    context: RequestContext
  ): Promise<VerifyOtpResponse> {
    const userId = this.verifyPendingToken(pendingToken);
    await otpService.verify(userId, code);

    const user = await userRepository.findById(userId);
    if (!user) {
      throw new AppError("Account not found", 401, ErrorCodes.UNAUTHORIZED);
    }

    await ensureSystemTenant();
    await auditService.record({
      tenantId: SYSTEM_TENANT_ID,
      actorUserId: userId,
      eventType: AuditEventTypes.EMAIL_VERIFIED,
      targetType: "AppUser",
      targetId: userId,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    // Surface any workspace invitations waiting on this email. A non-empty
    // list tells the client to join an existing workspace (ADMIN/MEMBER)
    // instead of creating a new one as OWNER.
    const memberships = await membershipRepository.findByUserId(userId);
    const now = new Date();
    const pendingInvitations: PendingInvitationSummary[] = memberships
      .filter(
        (m) =>
          m.status === "INVITED" &&
          m.tenant.status === "ACTIVE" &&
          m.inviteExpiresAt !== null &&
          m.inviteExpiresAt > now
      )
      .map((m) => ({
        membershipId: m.id,
        tenantId: m.tenantId,
        tenantName: m.tenant.name,
        role: m.role,
      }));

    const pending = buildPendingToken(userId);
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        ...NO_PLATFORM_ACCESS,
      },
      emailVerified: true,
      pendingInvitations,
      pendingToken: pending.token,
      expiresIn: pending.expiresIn,
    };
  }

  /** Phase 3: resend the email OTP (cooldown + hourly cap enforced in otpService). */
  async resendEmailOtp(
    pendingToken: string,
    context: RequestContext
  ): Promise<{ message: string; cooldownMs: number }> {
    const userId = this.verifyPendingToken(pendingToken);
    const { cooldownMs } = await otpService.resend(userId);

    await ensureSystemTenant();
    await auditService.record({
      tenantId: SYSTEM_TENANT_ID,
      actorUserId: userId,
      eventType: AuditEventTypes.OTP_SENT,
      targetType: "AppUser",
      targetId: userId,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return { message: "Verification code sent", cooldownMs };
  }

  async forgotPassword(input: ForgotPasswordInput, context: RequestContext): Promise<{ message: string }> {
    const genericMessage = "If an account exists for that email, a password reset code has been sent.";
    // A mailbox address works here too, and the code goes to the account's
    // own email — the one place a person reliably receives mail before they
    // can sign in.
    const user = (await findSignInAccount(input.email))?.user ?? null;
    if (!user || user.status === "DISABLED") return { message: genericMessage };
    try {
      await otpService.issuePasswordReset(user.id, user.email);
    } catch (error) {
      // Cooldown / hourly-cap must not reveal that the account exists.
      if (error instanceof AppError &&
        (error.code === ErrorCodes.OTP_COOLDOWN || error.code === ErrorCodes.OTP_RESEND_LIMIT)) {
        return { message: genericMessage };
      }
      throw error;
    }
    await ensureSystemTenant();
    await auditService.record({
      tenantId: SYSTEM_TENANT_ID, actorUserId: user.id,
      eventType: AuditEventTypes.PASSWORD_RESET_REQUESTED,
      targetType: "AppUser", targetId: user.id,
      requestId: context.requestId, ipAddress: context.ipAddress, userAgent: context.userAgent,
    });
    return { message: genericMessage };
  }

  async resetPassword(input: ResetPasswordInput, context: RequestContext): Promise<{ message: string }> {
    // The same identifier the code was requested with, so it resolves to the
    // same account.
    const user = (await findSignInAccount(input.email))?.user ?? null;
    if (!user || user.status === "DISABLED") {
      throw new AppError("Invalid or expired code", 400, ErrorCodes.OTP_INVALID);
    }
    await otpService.verifyPasswordReset(user.id, input.code);
    if (await verifyPassword(input.newPassword, user.passwordHash)) {
      throw new AppError("New password must be different from your current password", 409, ErrorCodes.CONFLICT);
    }
    const passwordHash = await hashPassword(input.newPassword);
    await ensureSystemTenant();
    await prisma.$transaction(async (tx) => {
      await tx.appUser.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await auditService.record({
        tenantId: SYSTEM_TENANT_ID, actorUserId: user.id,
        eventType: AuditEventTypes.PASSWORD_RESET_COMPLETED,
        targetType: "AppUser", targetId: user.id,
        requestId: context.requestId, ipAddress: context.ipAddress, userAgent: context.userAgent,
      }, tx);
    });
    await securityAlertService.recordPasswordReset(
      (await this.activeTenantForUser(user)) ?? SYSTEM_TENANT_ID,
      user.id,
      user.email,
      {
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        requestId: context.requestId,
      }
    );
    return { message: "Password has been reset. You can now sign in with your new password." };
  }

  async login(input: LoginInput, context: RequestContext): Promise<AuthState> {
    // The account email or a personal mailbox address; see findSignInAccount.
    const account = await findSignInAccount(input.email);
    const user = account?.user ?? null;
    if (!user) {
      await this.recordLoginFailure(null, input.email, "unknown_email", context);
      throw new AppError("Invalid email or password", 401, ErrorCodes.UNAUTHORIZED);
    }

    // A Google- or Microsoft-only account has no password hash. Say so explicitly rather
    // than returning "invalid password" — the user has no password to get
    // wrong, and a vague error just sends them to the reset flow in a loop.
    if (!user.passwordHash) {
      await this.recordLoginFailure(user.id, input.email, "password_login_unavailable", context);
      throw new AppError(await this.passwordlessSignInHint(user.id), 401, ErrorCodes.UNAUTHORIZED);
    }

    const passwordValid = await verifyPassword(input.password, user.passwordHash);
    if (!passwordValid) {
      await this.recordLoginFailure(user.id, input.email, "invalid_password", context);
      throw new AppError("Invalid email or password", 401, ErrorCodes.UNAUTHORIZED);
    }

    // Credentials are valid — from here we return typed states, never generic
    // errors, so the client can render the right screen. `workspace` is set
    // only by the Member login, which always opens the Member workspace.
    // Signing in with a mailbox address opens that mailbox's workspace,
    // unless the client named one explicitly.
    return this.resolveAuthState(
      user,
      input.tenantId ?? account?.tenantId,
      context,
      input.workspace,
      input.rememberMe === true
    );
  }

  /**
 * Google sign-in. Verifies the ID token, resolves it to an AppUser, then
 * hands off to the same resolveAuthState() the password path uses — so
 * workspace selection, staff console, suspended accounts and pending
 * invitations all behave identically regardless of how the user proved
 * their identity.
 *
* This owns POST /auth/google. Selecting a Google account signs the user in
  * and lands them in their own workspace; there is no second code step,
  * because the ID token is already Google's signed assertion that it verified
  * the address. The session resolves to the same console a password sign-in
  * would open for that account — the role decides it, not the method.
 *
 * Preferred over googleLogin() below on the identity model too: UserIdentity
 * supports multiple providers per user and survives a Google address change,
 * where the AppUser.googleId column does neither.
 */
  async loginWithGoogle(
    input: GoogleLoginInput,
    context: RequestContext
  ): Promise<AuthState> {
    const profile = await verifyGoogleIdToken(input.idToken);
    return this.signInWithIdentity("GOOGLE", profile, context, input.rememberMe === true, input.workspace);
  }

  /**
   * "Continue with Microsoft". The same contract as Google above: the browser
   * hands over a Microsoft identity platform ID token, verified in
   * microsoft.verifier.ts (signature, audience, issuer, tenant and, crucially,
   * that Microsoft vouches for the email), and the account it resolves to
   * lands on the same console any other sign-in would open.
   */
  async loginWithMicrosoft(
    input: MicrosoftLoginInput,
    context: RequestContext
  ): Promise<AuthState> {
    const profile = await verifyMicrosoftIdToken(input.idToken);
    return this.signInWithIdentity(
      "MICROSOFT",
      { ...profile, avatarUrl: null },
      context,
      input.rememberMe === true,
      input.workspace
    );
  }

  /**
   * Shared by every external identity provider: find the linked account,
   * create one, or link to an existing verified account, then resolve the
   * sign-in exactly as the password path does.
   *
   * `intendedWorkspace` is "MEMBER" from the Member sign-in page. That page
   * never creates an account: a person with no Zoiko Mail account has no
   * Member access to grant, and a new account would only lead to creating a
   * workspace, which is the Owner console.
   */
  private async signInWithIdentity(
    provider: "GOOGLE" | "MICROSOFT",
    profile: { providerUserId: string; email: string; displayName: string; avatarUrl?: string | null },
    context: RequestContext,
    remember: boolean,
    intendedWorkspace?: SignInIntent
  ): Promise<AuthState> {
    const providerName = provider === "GOOGLE" ? "Google" : "Microsoft";

    // 1. Returning user — the provider account is already linked.
    const identity = await prisma.userIdentity.findUnique({
      where: {
        provider_providerUserId: {
          provider,
          providerUserId: profile.providerUserId,
        },
      },
      include: { user: true },
    });

    if (identity) {
      await prisma.userIdentity.update({
        where: { id: identity.id },
        // Provider addresses can change; keep the record current.
        data: { lastUsedAt: new Date(), email: profile.email },
      });
      return this.resolveAuthState(identity.user, undefined, context, intendedWorkspace, remember);
    }

    const existingUser = await userRepository.findByEmail(profile.email);
    await ensureSystemTenant();

    if (!existingUser && intendedWorkspace === "MEMBER") {
      throw memberAccessDenied("no_account", providerName);
    }

    // 2. Brand-new identity. The provider already verified the address, so
    //    this account skips the OTP step entirely — that's the UX win.
    if (!existingUser) {
      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.appUser.create({
          data: {
            email: profile.email,
            // Null, not an empty string: a provider-only account has no
            // password, and the column is nullable. main wrote "" because
            // its schema still declared the field non-null while its own
            // migration had already dropped the constraint; that drift is
            // fixed here, so the honest value fits.
            passwordHash: null,
            displayName: profile.displayName,
            avatarUrl: profile.avatarUrl ?? null,
            status: "ACTIVE",
            emailVerifiedAt: new Date(),
          },
        });
        await tx.userIdentity.create({
          data: {
            userId: user.id,
            provider,
            providerUserId: profile.providerUserId,
            email: profile.email,
            lastUsedAt: new Date(),
          },
        });
        await auditService.record({
          tenantId: SYSTEM_TENANT_ID,
          actorUserId: user.id,
          eventType:
            provider === "GOOGLE"
              ? AuditEventTypes.USER_REGISTERED_VIA_GOOGLE
              : AuditEventTypes.USER_REGISTERED_VIA_MICROSOFT,
          targetType: "AppUser",
          targetId: user.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { email: user.email },
        }, tx);
        return user;
      });

      return this.resolveAuthState(created, undefined, context, intendedWorkspace, remember);
    }

    // 3. A local account already holds this email — decide whether to link.
    //
    // The dangerous case: register() creates a PENDING_VERIFICATION user
    // before OTP is confirmed. If we auto-linked those, an attacker could
    // register victim@gmail.com, never verify, and then the real victim's
    // Google or Microsoft sign-in would drop them into the attacker's account.
    // So we only link when the local side has independently proven ownership.
    const claimingInvite = existingUser.status === "INVITED";
    const locallyVerified = existingUser.emailVerifiedAt !== null;

    if (!claimingInvite && !locallyVerified) {
      await auditService.record({
        tenantId: SYSTEM_TENANT_ID,
        actorUserId: existingUser.id,
        eventType:
          provider === "GOOGLE"
            ? AuditEventTypes.GOOGLE_LOGIN_BLOCKED
            : AuditEventTypes.MICROSOFT_LOGIN_BLOCKED,
        targetType: "AppUser",
        targetId: existingUser.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { email: profile.email, reason: "local_account_unverified" },
      });
      throw new AppError(
        `An unverified account already exists for this email. Finish email verification, then sign in with ${providerName}.`,
        409,
        ErrorCodes.EMAIL_NOT_VERIFIED
      );
    }

    const linked = await prisma.$transaction(async (tx) => {
      const user = await tx.appUser.update({
        where: { id: existingUser.id },
        data: {
          // Claiming an invitation activates the placeholder identity, the
          // same way register() does for the password path.
          status: claimingInvite ? "ACTIVE" : existingUser.status,
          emailVerifiedAt: existingUser.emailVerifiedAt ?? new Date(),
          avatarUrl: existingUser.avatarUrl ?? profile.avatarUrl ?? null,
        },
      });
      await tx.userIdentity.create({
        data: {
          userId: user.id,
          provider,
          providerUserId: profile.providerUserId,
          email: profile.email,
          lastUsedAt: new Date(),
        },
      });
      await auditService.record({
        tenantId: SYSTEM_TENANT_ID,
        actorUserId: user.id,
        eventType: AuditEventTypes.IDENTITY_LINKED,
        targetType: "AppUser",
        targetId: user.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { provider, email: profile.email, claimedInvite: claimingInvite },
      }, tx);
      return user;
    });

    return this.resolveAuthState(linked, undefined, context, intendedWorkspace, remember);
  }

  /**
   * What to tell someone who tries a password on an account that has none:
   * name the provider they actually use, so they are not sent round the
   * reset flow for a password that never existed.
   */
  private async passwordlessSignInHint(userId: string): Promise<string> {
    const identities = await prisma.userIdentity.findMany({
      where: { userId },
      select: { provider: true },
      orderBy: { lastUsedAt: "desc" },
    });
    const providers = identities.map((identity) => identity.provider);
    if (providers.includes("MICROSOFT") && !providers.includes("GOOGLE")) {
      return "This account signs in with Microsoft. Use \"Continue with Microsoft\" instead.";
    }
    return "This account signs in with Google. Use \"Continue with Google\" instead.";
  }

  /** Ordered guard chain. First matching guard decides the state. */
  /**
   * `intendedWorkspace` fixes the console the session is bound to. Left
   * undefined it follows the membership role, which is what both password and
   * Google sign-in want — the same account lands on the same console however
   * it signed in.
   */
  private async resolveAuthState(
    user: Awaited<ReturnType<typeof userRepository.findByEmail>> & {},
    selectedTenantId: string | undefined,
    context: RequestContext,
    intendedWorkspace?: SignInIntent,
    // "Remember me for 30 days". Carried through the selection and MFA
    // tokens, so the choice made on the sign-in page survives the extra step.
    remember = false
  ): Promise<AuthState> {
    const publicUser: PublicUser = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
    };

    // The Member sign-in (main /login page) opens the Member workspace or
    // nothing. Every refusal below is raised before any token is minted.
    const memberOnly = intendedWorkspace === "MEMBER";
    const refuseMember = async (reason: Parameters<typeof memberAccessDenied>[0]) => {
      await this.recordSignInRefusal(user.id, user.email, `member_signin_${reason}`, context);
      return memberAccessDenied(reason);
    };

    // 1. Account status (evaluated before any tenant concern).
    if (user.status === "PENDING_VERIFICATION") {
      // An unverified registration has no workspace yet; finishing it means
      // creating one, which is the Owner console, not this sign-in.
      if (memberOnly) throw await refuseMember("no_workspace");
      const pending = buildPendingToken(user.id);
      return {
        state: "EMAIL_VERIFICATION_REQUIRED",
        user: publicUser,
        pendingToken: pending.token,
        expiresIn: pending.expiresIn,
      };
    }
    if (user.status === "SUSPENDED") {
      await this.recordLoginFailure(user.id, user.email, "account_suspended", context);
      return { state: "ACCOUNT_SUSPENDED", user: publicUser };
    }
    if (user.status === "DISABLED") {
      await this.recordLoginFailure(user.id, user.email, "account_disabled", context);
      return { state: "ACCOUNT_DISABLED", user: publicUser };
    }
    // ACTIVE and INVITED fall through to membership resolution.

    // 2. Platform-staff branch — staff resolve to a console, not a tenant.
    if (user.platformRole !== "NONE") {
      // The staff console is never reachable from the Member sign-in.
      if (memberOnly) throw await refuseMember("staff");
      // Support actors are named in AC-002 alongside Owners and Admins, and a
      // staff console reaches across every workspace, so the gate matters more
      // here than anywhere.
      const staffGate = await this.mfaGate(
        user,
        publicUser,
        undefined,
        { kind: "platform", platformRole: user.platformRole },
        user.platformRole,
        context,
        remember
      );
      if (staffGate) return staffGate;

      const platform = buildPlatformToken(user.id, user.platformRole);
      await ensureSystemTenant();
      await auditService.record({
        tenantId: SYSTEM_TENANT_ID,
        actorUserId: user.id,
        eventType: AuditEventTypes.LOGIN_SUCCESS,
        targetType: "AppUser",
        targetId: user.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { platformRole: user.platformRole },
      });
      const isSupportStaff = user.platformRole === "SUPPORT" || user.platformRole === "SUPER_ADMIN";
      return {
        state: "STAFF_CONSOLE",
        user: {
          ...publicUser,
          platformRole: user.platformRole,
          platformAccess: {
            isSupportStaff,
            scope: "PLATFORM",
            status: "ACTIVE",
            expiresAt: null,
          },
        },
        platformRole: user.platformRole,
        platformToken: platform.token,
        expiresIn: platform.expiresIn,
      };
    }

    // 3. Resolve every membership (repository no longer hides non-active ones).
    const memberships = await membershipRepository.findByUserId(user.id);
    let nonRemoved = memberships.filter((m) => m.status !== "REMOVED");
    const invited = nonRemoved.filter((m) => m.status === "INVITED");

    if (memberOnly) {
      // No workspace at all: nothing to open, and NO_WORKSPACE would lead to
      // creating one (the Owner console).
      if (nonRemoved.length === 0) throw await refuseMember("no_workspace");
      // Only workspaces where the person's mailbox allows Member are offered
      // or opened, invitations included: an invitation to a seat whose
      // mailbox excludes Member would be accepted (and committed) only for
      // the join to refuse the session. An invited seat with no mailbox yet
      // passes, as everywhere (it gets a Member mailbox on first use).
      const eligible: typeof nonRemoved = [];
      for (const membership of nonRemoved) {
        if (memberWorkspaceAuthorized(await mailboxWorkspacesFor(membership.id))) {
          eligible.push(membership);
        }
      }
      if (eligible.length === 0) throw await refuseMember("no_member_access");
      nonRemoved = eligible;
    }

    // The admin sign-in (/login/admin) offers and opens only seats with a
    // console the person may use: an Owner, Admin or Support role whose
    // console the admin's Workspace Access setting allows. A Member seat, or
    // a console unticked on the person's mailbox, is left out rather than
    // opened as the Member workspace; with nothing left, the sign-in is
    // refused and pointed at the Member sign-in. Invitations are filtered the
    // same way, so a Member invitation is accepted from /login instead. A
    // person with no seats at all still reaches NO_WORKSPACE below: creating a
    // workspace makes them its Owner, which is this page's business.
    if (intendedWorkspace === "CONSOLE" && nonRemoved.length > 0) {
      const eligible: typeof nonRemoved = [];
      for (const membership of nonRemoved) {
        if (consoleWorkspaceAuthorized(membership.role, await mailboxWorkspacesFor(membership.id))) {
          eligible.push(membership);
        }
      }
      if (eligible.length === 0) {
        const reason = consoleRefusalReason(nonRemoved.map((m) => m.role));
        await this.recordSignInRefusal(user.id, user.email, `console_signin_${reason}`, context);
        throw consoleAccessDenied(reason);
      }
      nonRemoved = eligible;
    }

    if (nonRemoved.length === 0) {
      if (invited.length > 0) {
        const pending = buildPendingToken(user.id, intendedWorkspace);
        return {
          state: "INVITATION_PENDING",
          user: publicUser,
          invitations: invited.map(toWorkspaceOption),
          pendingToken: pending.token,
        };
      }

      // Attach a pending token so the client can call /auth/create-workspace.
      // Without it a verified user with no membership has no way forward —
      // which is the state every brand-new Google signup lands in.
      const noWorkspacePending = buildPendingToken(user.id);
      return {
        state: "NO_WORKSPACE",
        user: publicUser,
        pendingToken: noWorkspacePending.token,
        expiresIn: noWorkspacePending.expiresIn,
      };
    }

    // 4. Explicit selection, or auto-resolve a single workspace.
    if (selectedTenantId) {
      const chosen = nonRemoved.find((m) => m.tenantId === selectedTenantId);
      if (!chosen) {
        const selection = buildSelectionToken(user.id, intendedWorkspace, remember);
        return {
          state: "WORKSPACE_SELECTION",
          user: publicUser,
          workspaces: nonRemoved.map(toWorkspaceOption),
          selectionToken: selection.token,
          expiresIn: selection.expiresIn,
        };
      }
      return this.resolveSelectedWorkspace(
        user,
        chosen,
        publicUser,
        context,
        intendedWorkspace,
        remember
      );
    }

    if (nonRemoved.length === 1) {
      return this.resolveSelectedWorkspace(
        user,
        nonRemoved[0]!,
        publicUser,
        context,
        intendedWorkspace,
        remember
      );
    }

    // 5. Multiple workspaces — let the client pick (statuses drive greying-out).

    // Issue a short-lived selection token so the client can call /auth/select-
    // workspace without asking the user for their password again. A Member
    // login's intent rides along, so the pick still opens the Member workspace.
    const selection = buildSelectionToken(user.id, intendedWorkspace, remember);
    return {
      state: "WORKSPACE_SELECTION",
      user: publicUser,
      workspaces: nonRemoved.map(toWorkspaceOption),
      selectionToken: selection.token,
      expiresIn: selection.expiresIn,
    };
  }

  /**
  * Second half of the split login flow. Called after /auth/login returned
  * WORKSPACE_SELECTION with a selectionToken; the client picked a workspace
  * and now we complete auth without asking for the password again.
  */
  async selectWorkspace(
    input: SelectWorkspaceInput,
    context: RequestContext
  ): Promise<AuthState> {
    // 1. Verify the selection token and extract userId.
    const { userId, jti, expiresAt, workspace, remember } = this.verifySelectionToken(
      input.selectionToken
    );

    // 2. Fetch the user record.
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new AppError("User not found", 404, ErrorCodes.NOT_FOUND);
    }

    // 3. Spend the token before the pick is resolved, not after.
    //
    //    Claiming it first is what makes this safe under concurrency: the
    //    primary key rejects the second of two simultaneous replays before
    //    either can open a session. Doing it afterwards would let both
    //    resolve, and two sessions would exist however the loser was then
    //    reported.
    await this.consumeSelectionToken(jti, userId, expiresAt);

    let result: AuthState;
    try {
      // All the membership-lookup, account-status, tenant-status and
      // membership-status logic lives in the shared resolver — we just point
      // it at the picked workspace.
      result = await this.resolveAuthState(user, input.tenantId, context, workspace, remember);
    } catch (error) {
      // The pick blew up rather than resolving, so nothing was issued. Hand
      // the token back or a transient fault would cost the user their login.
      await this.releaseSelectionToken(jti);
      throw error;
    }

    // 4. Only a real session — or a challenge that will become one — spends
    //    the login. A pick that resolved to anything else, a suspended
    //    workspace or a membership still pending, issued nothing, so the
    //    token is returned and the user can choose a different workspace
    //    instead of being sent back to sign in.
    //
    //    An MFA challenge counts as spent (AC-002). It is not a dead end: it
    //    already names the workspace it will open, so releasing the token
    //    would let one password entry raise challenges for several
    //    workspaces at once.
    const spent =
      result.state === "SIGNED_IN" ||
      result.state === "MFA_REQUIRED" ||
      result.state === "MFA_ENROLLMENT_REQUIRED";
    if (!spent) {
      await this.releaseSelectionToken(jti);
    }

    return result;
  }

  /**
   * Marks a selection token as spent, or refuses if it already was.
   *
   * The token is a stateless JWT: verifying it proves only that we minted it
   * and that it has not expired, never that it is unused. This row is the
   * only thing that makes one sign-in worth one workspace.
   */
  private async consumeSelectionToken(
    jti: string,
    userId: string,
    expiresAt: Date
  ): Promise<void> {
    try {
      await prisma.usedSelectionToken.create({
        data: { jti, userId, expiresAt },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new AppError(
          "This sign-in has already opened a workspace. Sign in again to switch workspace.",
          401,
          ErrorCodes.TOKEN_REUSED
        );
      }
      throw error;
    }
  }

  /** Returns an unspent token to circulation after a pick that issued nothing. */
  private async releaseSelectionToken(jti: string): Promise<void> {
    await prisma.usedSelectionToken.deleteMany({ where: { jti } });
  }

  /**
   * Evaluate one chosen workspace: tenant status first, then membership status.
   *
   * `intendedWorkspace` is the console the sign-in is aiming at, passed
   * through from resolveAuthState so the session it issues is bound to it.
   * Left undefined it follows the membership role.
   */
  /**
   * Whether this sign-in owes a second factor, and the state that asks for it.
   *
   * Returns null when the role does not require MFA, which leaves the member
   * path exactly as it was — AC-002 names Owners, Admins and Support, and
   * compelling every member into an authenticator would be a different
   * decision than the one the specification made.
   */
  private async mfaGate(
    user: { id: string },
    publicUser: PublicUser,
    workspace: WorkspaceOption | undefined,
    intent: MfaChallengeTokenPayload["intent"],
    role: MembershipRole | Exclude<PlatformRole, "NONE">,
    context: RequestContext,
    remember = false
  ): Promise<AuthState | null> {
    // A session opened for the Member workspace owes no second factor,
    // whatever the role (product decision, 13 Oct 2026: the Member login is
    // email and password only). That session acts as a member — actingRole
    // narrows it and the console gate refuses it any privileged console — so
    // what AC-002 protects, the Owner, Admin and Support authority, is not in
    // it. Those consoles still require MFA through the standard sign-in.
    if (intent.kind === "tenant" && intent.workspace === "MEMBER") return null;
    // const required =
    // intent.kind === "platform" || roleRequiresMfa(role as MembershipRole);
    const required = mfaEnforcementEnabled() && (intent.kind === "platform" || roleRequiresMfa(role as MembershipRole));
    if (!required) return null;

    const enrolled = await mfaService.isEnrolled(user.id);
    const challenge = buildMfaChallengeToken(user.id, intent, !enrolled, remember);

    await ensureSystemTenant();
    await auditService.record({
      tenantId: intent.kind === "tenant" ? intent.tenantId : SYSTEM_TENANT_ID,
      actorUserId: user.id,
      eventType: enrolled ? "MFA_CHALLENGE_ISSUED" : "MFA_ENROLMENT_REQUIRED",
      targetType: "AppUser",
      targetId: user.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { role },
    });

    if (!enrolled) {
      return {
        state: "MFA_ENROLLMENT_REQUIRED",
        user: publicUser,
        workspace,
        mfaToken: challenge.token,
        expiresIn: challenge.expiresIn,
        requiredBecause: String(role),
      };
    }

    return {
      state: "MFA_REQUIRED",
      user: publicUser,
      workspace,
      mfaToken: challenge.token,
      expiresIn: challenge.expiresIn,
      remainingRecoveryCodes: await prisma.mfaRecoveryCode.count({
        where: { userId: user.id, usedAt: null },
      }),
    };
  }

  /**
   * Finish a sign-in that was waiting on a second factor.
   *
   * The membership is re-read rather than trusted from the token, because
   * minutes may have passed: a revoked membership, a suspended workspace or a
   * disabled account must all stop the session here rather than be discovered
   * on the next request.
   */
  async completeMfaChallenge(
    challengeToken: string,
    code: string,
    context: RequestContext
  ): Promise<AuthState> {
    const payload = readMfaChallengeToken(challengeToken);
    await mfaService.verifyChallenge(payload.sub, code, context);

    const user = await prisma.appUser.findUnique({ where: { id: payload.sub } });
    assertAccountCanSignIn(user);

    if (payload.intent.kind === "platform") {
      const platform = buildPlatformToken(user.id, payload.intent.platformRole);
      await ensureSystemTenant();
      await auditService.record({
        tenantId: SYSTEM_TENANT_ID,
        actorUserId: user.id,
        eventType: AuditEventTypes.LOGIN_SUCCESS,
        targetType: "AppUser",
        targetId: user.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { platformRole: payload.intent.platformRole, mfa: true },
      });
      return {
        state: "STAFF_CONSOLE",
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          platformRole: payload.intent.platformRole,
          platformAccess: {
            isSupportStaff: true,
            scope: "PLATFORM",
            status: "ACTIVE",
            expiresAt: null,
          },
        },
        platformRole: payload.intent.platformRole,
        platformToken: platform.token,
        expiresIn: platform.expiresIn,
      };
    }

    const membership = await membershipRepository.findByUserAndTenant(
      user.id,
      payload.intent.tenantId
    );
    if (!membership || membership.status !== "ACTIVE" || membership.tenant.status !== "ACTIVE") {
      throw new AppError("This workspace is no longer available", 403, ErrorCodes.FORBIDDEN);
    }

    // MFA is mandatory here, so this — not resolveSelectedWorkspace — is
    // where an ordinary sign-in actually completes. Before issueSession,
    // because that writes the refresh row for this device and afterwards
    // every device looks like one the account already knows.
    await securityAlertService.recordNewDeviceLogin(
      membership.tenantId,
      user.id,
      context.userAgent ?? null,
      {
        ipAddress: context.ipAddress ?? null,
        deviceLabel: labelForUserAgent(context.userAgent),
        requestId: context.requestId,
      }
    );

    const session = await issueSession(
      membership,
      payload.intent.workspace,
      undefined,
      undefined,
      {
        deviceLabel: labelForUserAgent(context.userAgent),
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      },
      payload.remember === true
    );
    await auditService.record({
      tenantId: membership.tenantId,
      actorUserId: user.id,
      eventType: AuditEventTypes.LOGIN_SUCCESS,
      targetType: "AppUser",
      targetId: user.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { mfa: true },
    });
    return { state: "SIGNED_IN", session };
  }

  /**
   * Enrol while holding only a challenge token.
   *
   * The account has no session yet — that is the point of the state — so
   * enrolment has to be reachable from the challenge, or a newly privileged
   * user would be locked out by the very control meant to protect them.
   */
  async enrolFromChallenge(challengeToken: string, context: RequestContext) {
    const payload = readMfaChallengeToken(challengeToken);
    const user = await prisma.appUser.findUniqueOrThrow({
      where: { id: payload.sub },
      select: { email: true },
    });
    return mfaService.beginEnrolment(payload.sub, user.email, context);
  }

  /** Confirm that enrolment, and sign in with the session it was blocking. */
  async confirmEnrolmentFromChallenge(
    challengeToken: string,
    code: string,
    context: RequestContext
  ): Promise<{ recoveryCodes: string[]; auth: AuthState }> {
    const payload = readMfaChallengeToken(challengeToken);
    const { recoveryCodes } = await mfaService.confirmEnrolment(payload.sub, code, context);

    // The code that just proved the authenticator is spent, so the sign-in
    // completes from the same act rather than asking for a second code
    // seconds later.
    const user = await prisma.appUser.findUniqueOrThrow({ where: { id: payload.sub } });
    // The check the verify path has always had. Without it, enrolling was a
    // way into a workspace that verifying would refuse.
    assertAccountCanSignIn(user);

    if (payload.intent.kind === "platform") {
      const platform = buildPlatformToken(user.id, payload.intent.platformRole);
      return {
        recoveryCodes,
        auth: {
          state: "STAFF_CONSOLE",
          user: {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            platformRole: payload.intent.platformRole,
            platformAccess: {
              isSupportStaff: true,
              scope: "PLATFORM",
              status: "ACTIVE",
              expiresAt: null,
            },
          },
          platformRole: payload.intent.platformRole,
          platformToken: platform.token,
          expiresIn: platform.expiresIn,
        },
      };
    }
    const membership = await membershipRepository.findByUserAndTenant(
      user.id,
      payload.intent.tenantId
    );
    if (!membership || membership.status !== "ACTIVE" || membership.tenant.status !== "ACTIVE") {
      throw new AppError("This workspace is no longer available", 403, ErrorCodes.FORBIDDEN);
    }
    // MFA is mandatory here, so this — not resolveSelectedWorkspace — is
    // where an ordinary sign-in actually completes. Before issueSession,
    // because that writes the refresh row for this device and afterwards
    // every device looks like one the account already knows.
    await securityAlertService.recordNewDeviceLogin(
      membership.tenantId,
      user.id,
      context.userAgent ?? null,
      {
        ipAddress: context.ipAddress ?? null,
        deviceLabel: labelForUserAgent(context.userAgent),
        requestId: context.requestId,
      }
    );

    const session = await issueSession(
      membership,
      payload.intent.workspace,
      undefined,
      undefined,
      {
        deviceLabel: labelForUserAgent(context.userAgent),
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      },
      payload.remember === true
    );
    return { recoveryCodes, auth: { state: "SIGNED_IN", session } };
  }

  private async resolveSelectedWorkspace(
    user: { id: string; email: string; displayName: string },
    membership: MembershipWithRelations,
    publicUser: PublicUser,
    context: RequestContext,
    intendedWorkspace?: SignInIntent,
    remember = false
  ): Promise<AuthState> {
    const workspace = toWorkspaceOption(membership);
    // Decided once, here, so the MFA challenge and the session it completes
    // name the same console.
    const scope = await sessionWorkspaceFor(membership, intendedWorkspace);

    if (membership.tenant.status === "DELETED_PENDING") {
      return { state: "WORKSPACE_DELETING", user: publicUser, workspace };
    }
    if (membership.tenant.status === "SUSPENDED") {
      return { state: "WORKSPACE_SUSPENDED", user: publicUser, workspace };
    }
    if (membership.status === "INVITED") {
      // A Member sign-in's intent rides along, so accepting this invitation
      // stays Member-only even if the client leaves `workspace` off the join.
      const pending = buildPendingToken(user.id, intendedWorkspace);
      return {
        state: "INVITATION_PENDING",
        user: publicUser,
        invitations: [workspace],
        pendingToken: pending.token,
      };
    }
    if (membership.status === "SUSPENDED") {
      return { state: "MEMBERSHIP_SUSPENDED", user: publicUser, workspace };
    }

    if (membership.status === "REMOVED") {
      if (intendedWorkspace === "MEMBER") throw memberAccessDenied("no_workspace");
      // Same treatment as the no-membership path: a removed member has no
      // workspace, so give them a token to create one rather than a dead end.
      const removedPending = buildPendingToken(user.id);
      return {
        state: "NO_WORKSPACE",
        user: publicUser,
        pendingToken: removedPending.token,
        expiresIn: removedPending.expiresIn,
      };
    }

    // The workspace this sign-in may open. The Member sign-in gets Member or
    // a refusal, never a console; the console sign-in gets its console, then
    // Member, or a refusal when the admin allowed neither. Checked here,
    // after the status states above (which open nothing) and before the MFA
    // challenge or session that would carry the scope.
    //
    // The admin sign-in is the mirror image: its console or a refusal, never
    // the Member workspace.
    if (
      !scope ||
      (intendedWorkspace === "MEMBER" && scope !== "MEMBER") ||
      (intendedWorkspace === "CONSOLE" && scope === "MEMBER")
    ) {
      await this.recordSignInRefusal(user.id, user.email, "workspace_not_authorised", context);
      if (intendedWorkspace === "MEMBER") throw memberAccessDenied("no_member_access");
      if (intendedWorkspace === "CONSOLE") throw consoleAccessDenied(consoleRefusalReason([membership.role]));
      throw noWorkspaceAuthorized();
    }

    // AC-002: "MFA is enforced for Owners, Admins and Support actors." The
    // gate sits here, immediately before the session is minted, because that
    // is the one place every password, Google and workspace-selection path
    // converges on.
    const gate = await this.mfaGate(
      user,
      publicUser,
      workspace,
      {
        kind: "tenant",
        tenantId: membership.tenantId,
        membershipId: membership.id,
        workspace: scope,
      },
      membership.role,
      context,
      remember
    );
    if (gate) return gate;

    // ACTIVE membership + ACTIVE tenant → sign in.
    //
    // The new-device check has to run before issueSession: that call writes
    // the refresh row for this device, and once it exists every sign-in
    // looks like one from a device the account already knows.
    await securityAlertService.recordNewDeviceLogin(
      membership.tenantId,
      user.id,
      context.userAgent ?? null,
      {
        ipAddress: context.ipAddress ?? null,
        deviceLabel: labelForUserAgent(context.userAgent),
        requestId: context.requestId,
      }
    );

    const session = await issueSession(
      membership,
      scope,
      undefined,
      undefined,
      {
        deviceLabel: labelForUserAgent(context.userAgent),
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      },
      remember
    );
    await auditService.record({
      tenantId: membership.tenantId,
      actorUserId: user.id,
      eventType: AuditEventTypes.LOGIN_SUCCESS,
      targetType: "AppUser",
      targetId: user.id,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return { state: "SIGNED_IN", session };
  }

  async refresh(
    input: RefreshInput,
    context: RequestContext
  ): Promise<AuthSessionResponse> {
    let payload: RefreshTokenPayload;

    try {
      const decoded = jwt.verify(input.refreshToken, env.JWT_REFRESH_SECRET);
      if (!isRefreshTokenPayload(decoded)) {
        throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
      }
      payload = decoded;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError("Refresh token expired", 401, ErrorCodes.TOKEN_EXPIRED);
      }
      throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
    }

    const tokenHash = hashToken(input.refreshToken);
    const storedToken = await prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (!storedToken) {
      throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
    }

    if (storedToken.revokedAt) {
      // A session ended on purpose — this device signed out, another device
      // or an administrator ended it — leaves stale tabs holding its token.
      // Presenting one is not theft, and treating it as theft would end every
      // other session and raise a critical alert each time it happened.
      if (revokedDeliberately(storedToken.revokedReason)) {
        throw new AppError(
          "This session was signed out. Sign in again to continue.",
          401,
          ErrorCodes.SESSION_REVOKED
        );
      }
      await this.handleRefreshTokenReuse(storedToken, context);
    }

    if (storedToken.expiresAt.getTime() <= Date.now()) {
      throw new AppError("Refresh token expired", 401, ErrorCodes.TOKEN_EXPIRED);
    }

    if (
      storedToken.userId !== payload.sub ||
      storedToken.tenantId !== payload.tenantId
    ) {
      throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
    }

    const membership = await membershipRepository.findByUserAndTenant(
      payload.sub,
      payload.tenantId
    );

    if (!membership || membership.id !== payload.membershipId) {
      throw new AppError(
        "Active tenant membership not found",
        403,
        ErrorCodes.FORBIDDEN
      );
    }

    // TODO(Phase 4): fold into the guard-chain resolver.
    if (membership.status !== "ACTIVE" || membership.tenant.status !== "ACTIVE") {
      throw new AppError(
        "Tenant membership is not active",
        403,
        ErrorCodes.FORBIDDEN
      );
    }

    if (membership.user.status !== "ACTIVE") {
      throw new AppError("User account is disabled", 403, ErrorCodes.FORBIDDEN);
    }

    // A console an admin has since removed from this person's mailbox is not
    // renewed. Same rule and message as the per-request check, so the client
    // handles both the same way: sign in again, landing in Member.
    const scope = payload.workspace ?? workspaceScopeForRole(membership.role);
    if (!consoleAuthorized(membership.role, scope, await mailboxWorkspacesFor(membership.id))) {
      throw new AppError(
        workspaceAccessRemovedMessage(scope),
        403,
        ErrorCodes.WORKSPACE_ACCESS_NOT_ASSIGNED,
        { workspace: scope }
      );
    }

    const session = await prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { id: storedToken.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: RevokedReason.ROTATED },
      });

      if (claimed.count !== 1) return null;

      // The scope comes from the presented token, not from the role: a
      // session stays on the console it opened for across a refresh rather
      // than being re-scoped to whatever the role now allows.
      const nextSession = await issueSession(
        membership,
        scope,
        tx,
        // Continue the same session across the rotation. A token minted
        // before session ids existed has no sid, and seeds one from its own
        // jti rather than being refused.
        payload.sid ?? payload.jti,
        // Carried across too, or the row this rotation replaces would lose
        // the device it belongs to and the next sign-in from the same
        // browser would read as a new one.
        {
          deviceLabel: labelForUserAgent(context.userAgent),
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
        // A remembered session stays remembered across rotations.
        payload.remember === true
      );
      await auditService.record(
        {
          tenantId: membership.tenantId,
          actorUserId: membership.userId,
          eventType: AuditEventTypes.REFRESH_TOKEN,
          targetType: "RefreshToken",
          targetId: storedToken.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        tx
      );
      return nextSession;
    });

    if (session === null) {
      return this.handleRefreshTokenReuse(storedToken, context);
    }

    return session;
  }

  async logout(input: LogoutInput, context: RequestContext): Promise<void> {
    // The token is verified for its side effect only — logout is resolved by
    // hash lookup below, so the decoded payload is not needed.
    try {
      const decoded = jwt.verify(input.refreshToken, env.JWT_REFRESH_SECRET);
      if (!isRefreshTokenPayload(decoded)) {
        throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
      }
    } catch {
      throw new AppError("Invalid refresh token", 401, ErrorCodes.TOKEN_INVALID);
    }

    const tokenHash = hashToken(input.refreshToken);

    const storedToken = await prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (storedToken && !storedToken.revokedAt) {
      await prisma.refreshToken.update({
        where: { id: storedToken.id },
        data: { revokedAt: new Date(), revokedReason: RevokedReason.LOGOUT },
      });

      await releaseActiveWorkspace(storedToken.userId, storedToken.tenantId);

      await auditService.record({
        tenantId: storedToken.tenantId,
        actorUserId: storedToken.userId,
        eventType: AuditEventTypes.LOGOUT,
        targetType: "RefreshToken",
        targetId: storedToken.id,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }
  }

  /**
   * Re-authenticate for a high-risk action — Security §5, AC-003.
   *
   * Deliberately re-checks the password rather than trusting the access
   * token: the token proves who signed in hours ago, and §5 wants evidence
   * that the person at the keyboard right now is the account holder.
   *
   * Audited whether it succeeds or fails. A run of failures against a
   * privileged action is exactly the signal §18's identity category exists
   * to capture.
   */
  async stepUp(
    input: { password: string },
    context: { userId: string; tenantId: string; requestId?: string; ipAddress?: string | null; userAgent?: string | null }
  ) {
    const user = await prisma.appUser.findUnique({
      where: { id: context.userId },
      select: { id: true, passwordHash: true },
    });
    if (!user) throw new AppError("Account not found", 404, ErrorCodes.NOT_FOUND);

    // A Google-only account has no password to re-enter. Saying so plainly
    // beats a generic refusal the person cannot act on.
    if (!user.passwordHash) {
      throw new AppError(
        "This account signs in with Google and has no password to confirm. Set a password before performing this action.",
        409,
        ErrorCodes.CONFLICT,
        { reason: "NO_PASSWORD_SET" }
      );
    }

    const ok = await verifyPassword(input.password, user.passwordHash);
    await auditService.record({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      eventType: ok ? "STEP_UP_SUCCEEDED" : "STEP_UP_FAILED",
      targetType: "AppUser",
      targetId: context.userId,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    if (!ok) throw new AppError("Password is incorrect", 401, ErrorCodes.UNAUTHORIZED);

    return buildStepUpToken(context.userId, context.tenantId);
  }

  // The one workspace a password reset alert should be filed under. Resets
  // happen on a public endpoint with no tenant context, so fall back to the
  // account's active workspace.
  private async activeTenantForUser(user: { id: string }): Promise<string | null> {
    const memberships = await membershipRepository.findByUserId(user.id);
    const live = memberships.find(
      (membership) => membership.status === "ACTIVE" && membership.tenant.status === "ACTIVE"
    );
    return live?.tenantId ?? null;
  }

  async changePassword(
    input: ChangePasswordInput,
    userId: string,
    tenantId: string,
    context: RequestContext,
    /**
     * The session making the change. It stays signed in; every other session
     * of the account ends. Without one, all sessions end, as before.
     */
    currentSessionId?: string | null
  ): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new AppError("Current password is incorrect", 401, ErrorCodes.UNAUTHORIZED);
    }
    if (!user.passwordHash) {
      throw new AppError(
        "This account signs in with Google and has no password to change.",
        400,
        ErrorCodes.VALIDATION_ERROR
      );
    }
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw new AppError("Current password is incorrect", 401, ErrorCodes.UNAUTHORIZED);
    }

    if (await verifyPassword(input.newPassword, user.passwordHash)) {
      throw new AppError(
        "New password must be different from the current password",
        409,
        ErrorCodes.CONFLICT
      );
    }

    const passwordHash = await hashPassword(input.newPassword);
    await prisma.$transaction(async (tx) => {
      await tx.appUser.update({ where: { id: userId }, data: { passwordHash } });
      // Every other session ends: whoever knew the old password is out. The
      // one making the change stays signed in — ending it too (as the
      // per-request session check now would) signed the person out the moment
      // they finished, and left their tab holding a revoked token that a later
      // refresh would have reported as stolen.
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
          // Spelled as an OR, not NOT(tenant AND session): SQL's NOT over a
          // NULL session id is NULL, which would quietly spare every sign-in
          // recorded before sessions were.
          ...(currentSessionId
            ? { OR: [{ tenantId: { not: tenantId } }, { sessionId: null }, { sessionId: { not: currentSessionId } }] }
            : {}),
        },
        data: { revokedAt: new Date(), revokedReason: RevokedReason.PASSWORD_CHANGED },
      });
      await auditService.record(
        {
          tenantId,
          actorUserId: userId,
          eventType: AuditEventTypes.PASSWORD_CHANGED,
          targetType: "AppUser",
          targetId: userId,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        tx
      );
    });
    // The other devices' live streams close with their sessions.
    sseManager.endSessions({ userId, tenantId, exceptSessionId: currentSessionId ?? null });
    await securityAlertService.recordPasswordChanged(tenantId, userId, user.email, {
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent ?? null,
      requestId: context.requestId,
    });
  }

  async logoutAll(
    userId: string,
    tenantId: string,
    context: RequestContext
  ): Promise<number> {
    const count = await prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshToken.updateMany({
        where: { userId, tenantId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: RevokedReason.LOGOUT_ALL },
      });

      await releaseActiveWorkspace(userId, tenantId, tx);

      await auditService.record(
        {
          tenantId,
          actorUserId: userId,
          eventType: AuditEventTypes.LOGOUT_ALL,
          targetType: "AppUser",
          targetId: userId,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { revokedSessionCount: revoked.count },
        },
        tx
      );
      return revoked.count;
    });
    sseManager.endSessions({ userId, tenantId });
    return count;
  }

  async getCurrentUser(req: Request): Promise<AuthSessionResponse["user"] & {
    tenant: AuthSessionResponse["tenant"];
    membership: AuthSessionResponse["membership"];
    workspace: WorkspaceScope;
    platformRole: PlatformRole;
    /**
     * How many workspaces this account can sign into.
     *
     * The profile menu offers "Switch workspace" only when there is somewhere
     * to switch to — showing it to the great majority who belong to exactly
     * one leads to a page telling them so.
     *
     * Counted, not listed: the names are the selection screen's job, and a
     * list here would put every workspace a person belongs to into a response
     * the shell holds for a minute.
     */
    workspaceCount: number;
    platformAccess: {
      isSupportStaff: boolean;
      scope: "PLATFORM" | "TENANT" | "NONE";
      status: "ACTIVE" | "EXPIRED" | "REVOKED" | "NONE";
      expiresAt: string | null;
    };
  }> {
    if (!req.tenantContext) {
      throw new AppError("Tenant context required", 403, ErrorCodes.FORBIDDEN);
    }

    const { user, tenant, membershipId, role, workspace } = req.tenantContext;

    // One indexed count (@@index([userId])) on a response the client caches
    // for a minute, so this is not on any hot path.
    const workspaceCount = await prisma.tenantMembership.count({
      where: { userId: user.id, status: "ACTIVE" },
    });
    const platformRole = user.platformRole;
    const isSupportStaff = platformRole === "SUPPORT" || platformRole === "SUPER_ADMIN";

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        planCode: tenant.planCode,
      },
      membership: {
        // The acting role, already narrowed by the session scope, so the
        // client is never told more authority than this session has.
        id: membershipId,
        role,
      },
      // Which console this session belongs to. The shells gate on this, so it
      // has to come from the server rather than be inferred from the role.
      workspace,
      workspaceCount,
      platformRole,
      platformAccess: {
        isSupportStaff,
        scope: isSupportStaff ? "PLATFORM" : "NONE",
        status: isSupportStaff ? "ACTIVE" : "NONE",
        expiresAt: null,
      },
    };
  }

  private verifyPendingToken(token: string): string {
    return this.readPendingToken(token).sub;
  }

  /** The verified pending token, claims included (see PendingTokenPayload). */
  private readPendingToken(token: string): PendingTokenPayload {
    let payload: unknown;

    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(
          "Pending session expired, please register again",
          401,
          ErrorCodes.TOKEN_EXPIRED
        );
      }
      throw new AppError("Invalid pending session", 401, ErrorCodes.TOKEN_INVALID);
    }

    if (!isPendingTokenPayload(payload)) {
      throw new AppError("Invalid pending session", 401, ErrorCodes.TOKEN_INVALID);
    }

    return {
      sub: payload.sub,
      type: "pending",
      ...(payload.workspace === "MEMBER" || payload.workspace === "CONSOLE" ? { workspace: payload.workspace } : {}),
    };
  }

  private verifySelectionToken(token: string): {
    userId: string;
    jti: string;
    expiresAt: Date;
    workspace?: SignInIntent;
    remember: boolean;
  } {
    let payload: unknown;

    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(
          "Workspace selection expired, please sign in again",
          401,
          ErrorCodes.TOKEN_EXPIRED
        );
      }
      throw new AppError("Invalid selection token", 401, ErrorCodes.TOKEN_INVALID);
    }

    if (!isSelectionTokenPayload(payload)) {
      throw new AppError("Invalid selection token", 401, ErrorCodes.TOKEN_INVALID);
    }

    // `exp` is set by jwt.sign from SELECTION_TOKEN_EXPIRES_IN and is in
    // seconds. Carried through so the spent-token row can be pruned once the
    // token could no longer be verified anyway.
    const exp = (payload as unknown as { exp?: number }).exp;
    return {
      userId: payload.sub,
      jti: payload.jti,
      expiresAt: new Date((exp ?? Math.floor(Date.now() / 1000)) * 1000),
      workspace: payload.workspace === "MEMBER" || payload.workspace === "CONSOLE" ? payload.workspace : undefined,
      remember: payload.remember === true,
    };
  }

  /**
   * A sign-in whose credentials were right but which may not open what it
   * asked for (see AuditEventTypes.LOGIN_REFUSED). Audited, but never counted
   * as a failed login: five refused Member sign-ins by an Owner are not a
   * credential-stuffing run.
   */
  private async recordSignInRefusal(
    userId: string,
    email: string,
    reason: string,
    context: RequestContext
  ): Promise<void> {
    await this.recordLoginFailure(userId, email, reason, context, { refused: true });
  }

  private async recordLoginFailure(
    userId: string | null,
    email: string,
    reason: string,
    context: RequestContext,
    options: { refused?: boolean } = {}
  ): Promise<void> {
    let tenantId = SYSTEM_TENANT_ID;

    if (userId) {
      const memberships = await membershipRepository.findByUserId(userId);
      const activeMembership = memberships.find(
        (membership) =>
          membership.status === "ACTIVE" && membership.tenant.status === "ACTIVE"
      );
      if (activeMembership) {
        tenantId = activeMembership.tenantId;
      }
    }

    if (tenantId === SYSTEM_TENANT_ID) {
      await ensureSystemTenant();
    }

    await auditService.record({
      tenantId,
      actorUserId: userId,
      eventType: options.refused ? AuditEventTypes.LOGIN_REFUSED : AuditEventTypes.LOGIN_FAILED,
      targetType: "AppUser",
      targetId: userId,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: {
        email,
        reason,
      },
    });

    // Surfaces a credential-stuffing run as an alert rather than as
    // something an owner would only find by reading the log. Skipped for
    // the system tenant, where there is no owner to tell.
    if (userId && tenantId !== SYSTEM_TENANT_ID && !options.refused) {
      await securityAlertService.recordFailedLoginBurst(tenantId, userId, email, {
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        requestId: context.requestId,
      });
    }
  }

  private async handleRefreshTokenReuse(
    token: { id: string; userId: string; tenantId: string },
    context: RequestContext
  ): Promise<never> {
    await prisma.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: {
          userId: token.userId,
          tenantId: token.tenantId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });

      await auditService.record(
        {
          tenantId: token.tenantId,
          actorUserId: token.userId,
          eventType: AuditEventTypes.REFRESH_TOKEN_REUSE,
          targetType: "RefreshToken",
          targetId: token.id,
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        tx
      );
    });

    const reuseActor = await userRepository.findById(token.userId);
    await securityAlertService.recordRefreshTokenReuse(
      token.tenantId,
      token.userId,
      reuseActor?.email ?? "unknown",
      {
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        deviceLabel: labelForUserAgent(context.userAgent),
        requestId: context.requestId,
      }
    );

    throw new AppError(
      "Refresh token reuse detected",
      401,
      ErrorCodes.TOKEN_REUSED
    );
  }
}

export const authService = new AuthService();
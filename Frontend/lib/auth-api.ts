import { apiRequest, ApiError } from "./api-client";
import { setTokens, setPlatformToken, clearTokens, getRefreshToken, clearPlatformToken } from "./auth-storage";
import {
  consoleSignInRefusal,
  getSignInIntent,
  memberSignInRefusal,
  setSignInIntent,
  type SignInIntent,
} from "./member-sign-in";

export interface LoginInput {
  email: string;
  password: string;
  tenantId?: string;
  /**
   * Which sign-in page this is. "MEMBER" (/login) opens the Member workspace
   * or is refused; anything else is the admin sign-in (/login/admin, and the
   * staff page), sent as "CONSOLE": an Owner, Admin, Support or staff console,
   * or a refusal, never the Member workspace.
   */
  workspace?: SignInIntent;
  /** "Remember me for 30 days": a 30-day session instead of the default 7. */
  rememberMe?: boolean;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  tenantName: string;
  planCode: string;
}

export interface VerifyOtpInput {
  code: string;
  token: string;
}

/** A workspace invitation waiting for this freshly-verified account. */
export interface PendingInvitation {
  membershipId: string;
  tenantId: string;
  tenantName: string;
  role: string;
}

export interface VerifyOtpResponse {
  user: { id: string; email: string; displayName: string };
  emailVerified: boolean;
  // Non-empty → the client should join an invited workspace as
  // ADMIN/MEMBER instead of creating a new one as OWNER.
  pendingInvitations: PendingInvitation[];
  pendingToken: string;
  expiresIn: string;
}

export interface ResendOtpInput {
  token: string;
}

export interface ResendOtpResponse {
  success: boolean;
  data: {
    message: string;
    cooldownMs: number;
  };
}

export interface CreateWorkspaceInput {
  token: string;
  tenantName: string;
  planCode: string;
}

export interface JoinWorkspaceInput {
  /** Pending-token (Bearer) used to authenticate the request. */
  token: string;
  membershipId: string;
  /**
   * Which page the join continues. Filled in automatically from the page the
   * sign-in or registration started on; callers need not pass it.
   */
  workspace?: SignInIntent;
}

export interface CreateWorkspaceResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  user: { id: string; email: string; displayName: string };
  tenant: { id: string; name: string; slug?: string; planCode: string };
  membership: { id: string; role: string };
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface ForgotPasswordInput {
  email: string;
}

export interface ResetPasswordInput {
  email: string;
  code: string;
  newPassword: string;
}

// Both password-recovery endpoints return a generic { message }.
export interface MessageResponse {
  message: string;
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

// The backend returns tokens in TWO different shapes:
//   login / refresh -> tokens at the TOP level of data (data.accessToken, ...)
//   register        -> tokens NESTED under data.tokens (data.tokens.accessToken)
// AuthResponse models both so callers can read either.
export interface AuthResponse {
  workspaces: Array<{ id: string; name: string; planCode?: string; role?: string; reason?: string }>;
  selectionToken: string;
  invitations: Array<{ id: string; name: string; planCode?: string; role?: string }>;
  workspace: any;
  pendingToken: any;
  data: any;
  user: { id: string; email: string; displayName: string };
  tenant: { id: string; name: string; planCode: string };
  membership: { id: string; role: string };
  // present on register
  tokens?: Tokens;
  // present on login / refresh
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: string;
  // staff (STAFF_CONSOLE) logins
  state?: string;
  platformRole?: string;
  platformToken?: string;
  // MFA_REQUIRED / MFA_ENROLLMENT_REQUIRED — AC-002. The challenge token is
  // all the account holds at that point; there is no session yet.
  mfaToken?: string;
  requiredBecause?: string;
  remainingRecoveryCodes?: number;
}

export interface MeResponse {
  id: string;
  email: string;
  displayName: string;
  tenant: { id: string; name: string; planCode: string };
  /** The acting role, already narrowed by the session's workspace scope. */
  membership: { id: string; role: "OWNER" | "ADMIN" | "MEMBER" | "SUPPORT" | string };
  /**
   * The workspace this session was opened for. Every shell gates on this, so
   * it must come from the server: a role alone cannot say which console a
   * session belongs to, because one role can sign into more than one.
   */
  workspace?: "OWNER" | "ADMIN" | "MEMBER" | "SUPPORT";
  /**
   * How many workspaces this account can sign into.
   *
   * The profile menu offers "Switch workspace" only when there is somewhere
   * to switch to. Optional so an older server that does not send it leaves
   * the item hidden rather than offering a page that would tell the person
   * they belong to one workspace.
   */
  workspaceCount?: number;
  platformRole: "NONE" | "SUPPORT" | "SUPER_ADMIN";
  platformAccess: {
    isSupportStaff: boolean;
    scope: "PLATFORM" | "TENANT" | "NONE";
    status: "ACTIVE" | "EXPIRED" | "REVOKED" | "NONE";
    expiresAt: string | null;
  };
}

// Pull tokens out regardless of which shape the endpoint used.
// Also extracts the staff "platform" token returned by STAFF_CONSOLE logins.
function extractTokens(data: any): { accessToken?: string; refreshToken?: string; platformToken?: string } {
  const src = data?.session ?? data?.tokens ?? data ?? {};
  return {
    accessToken:
      src?.accessToken ?? src?.access_token ??
      data?.accessToken ?? data?.access_token,
    refreshToken:
      src?.refreshToken ?? src?.refresh_token ??
      data?.refreshToken ?? data?.refresh_token,
    platformToken: src?.platformToken ?? data?.platformToken,
  };
}

/**
 * Store whatever tokens an auth response carries.
 *
 * Four paths issue a session now — sign-in, workspace selection, an answered
 * MFA challenge and an enrolment that completes one — so the token handling
 * lives in one place rather than being repeated at each.
 */
function applyAuthTokens(data: AuthResponse): void {
  const { accessToken, refreshToken, platformToken } = extractTokens(data);
  if (accessToken) setTokens(accessToken, refreshToken);
  if (platformToken) setPlatformToken(platformToken);
}

/**
 * Ends a session the server issued but this client refuses to use, without
 * ever storing it: a best-effort revoke of its refresh token, so it does not
 * stay live on the server either.
 */
export async function discardIssuedSession(data: AuthResponse): Promise<void> {
  const { refreshToken } = extractTokens(data);
  if (!refreshToken) return;
  try {
    await apiRequest("/auth/logout", { method: "POST", body: { refreshToken }, auth: false });
  } catch {
    /* the session is never stored here; the server revoke is a courtesy */
  }
}

/**
 * The client half of the two-page rule (lib/member-sign-in.ts): a Member
 * sign-in whose answer is anything but a Member session, or an admin-console
 * sign-in whose answer is a Member session, is refused before a single token
 * is stored, and the issued session is revoked.
 */
async function refuseUnlessAllowed(data: AuthResponse, intent: SignInIntent | null): Promise<void> {
  if (!intent) return;
  const refusal = intent === "MEMBER" ? memberSignInRefusal(data) : consoleSignInRefusal(data);
  if (!refusal) return;
  await discardIssuedSession(data);
  throw new ApiError(403, refusal, intent === "MEMBER" ? "MEMBER_ACCESS_DENIED" : "CONSOLE_ACCESS_DENIED");
}

/** A sign-in is the Member one only when it says so; every other caller is a console page. */
function intentOf(workspace?: SignInIntent): SignInIntent {
  return workspace === "MEMBER" ? "MEMBER" : "CONSOLE";
}

export async function login(input: LoginInput): Promise<AuthResponse> {
  const intent = intentOf(input.workspace);
  const data = await apiRequest<AuthResponse>("/auth/login", {
    method: "POST",
    body: { ...input, workspace: intent },
    auth: false,
  });
  // Recorded once the server has answered: a refused attempt must not
  // relabel another flow still in progress in this tab (lib/member-sign-in).
  setSignInIntent(intent);

  // A new login must replace ANY previous session state. Otherwise a stale
  // platform token from a prior staff session disables useMe() for the
  // new tenant user (useMe checks `!getPlatformToken()`), leaving the
  // member dashboard permanently stuck on "Loading…" because me never
  // resolves. Same problem in reverse if tenant tokens outlive a staff
  // login. Clear everything, then set what the new response gave us.
  clearTokens();
  clearPlatformToken();

  await refuseUnlessAllowed(data, intent);
  applyAuthTokens(data);
  return data;
}

export async function googleLogin(
  idToken: string,
  rememberMe?: boolean,
  workspace?: SignInIntent
): Promise<AuthResponse> {
  return providerLogin("/auth/google", idToken, rememberMe, workspace);
}

/** "Continue with Microsoft": the ID token from the Microsoft popup (lib/microsoft-auth.ts). */
export async function microsoftLogin(
  idToken: string,
  rememberMe?: boolean,
  workspace?: SignInIntent
): Promise<AuthResponse> {
  return providerLogin("/auth/microsoft", idToken, rememberMe, workspace);
}

async function providerLogin(
  path: "/auth/google" | "/auth/microsoft",
  idToken: string,
  rememberMe?: boolean,
  workspace?: SignInIntent
): Promise<AuthResponse> {
  const intent = intentOf(workspace);
  const data = await apiRequest<AuthResponse>(path, {
    method: "POST",
    body: {
      idToken,
      ...(rememberMe ? { rememberMe: true } : {}),
      workspace: intent,
    },
    auth: false,
  });
  // After the answer, as in login().
  setSignInIntent(intent);

  clearTokens();
  clearPlatformToken();

  await refuseUnlessAllowed(data, intent);
  applyAuthTokens(data);
  return data;
}

/**
 * `intent` is the page the Register tab is on. On /login it is MEMBER: the
 * account joins the workspaces that invited it, in the Member workspace. On
 * /login/admin it is CONSOLE: it joins as an Owner, Admin or Support seat, or
 * creates a workspace and becomes its Owner.
 */
export async function register(input: RegisterInput, intent: SignInIntent = "CONSOLE"): Promise<AuthResponse> {
  setSignInIntent(intent);
  const data = await apiRequest<AuthResponse>("/auth/register", {
    method: "POST",
    body: input,
    auth: false,
  });
  const { accessToken, refreshToken } = extractTokens(data);
  if (accessToken) setTokens(accessToken, refreshToken);
  return data;
}

export async function changePassword(input: ChangePasswordInput): Promise<void> {
  await apiRequest("/auth/change-password", { method: "POST", body: input });
}

export async function getMe(): Promise<MeResponse> {
  return apiRequest<MeResponse>("/auth/me");
}

/** The account's own details, as GET /users/me returns them — more than /auth/me carries. */
export interface Profile {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  phoneNumber: string | null;
  timezone: string | null;
  language: string | null;
  /** One summary notification a day (Settings → Mailbox Preferences). */
  dailyDigest: boolean;
  createdAt: string;
}

/** The fields a member may change about themselves (PATCH /users/me). */
export interface UpdateProfileInput {
  displayName?: string;
  phoneNumber?: string | null;
  timezone?: string;
  language?: string;
  dailyDigest?: boolean;
}

export async function getProfile(): Promise<Profile> {
  return apiRequest<Profile>("/users/me");
}

export async function updateProfile(input: UpdateProfileInput): Promise<Profile> {
  return apiRequest<Profile>("/users/me", { method: "PATCH", body: input });
}

export async function logout(): Promise<void> {
  const refreshToken = getRefreshToken();
  try {
    await apiRequest("/auth/logout", {
      method: "POST",
      body: { refreshToken }, // camelCase — matches the backend
    });
  } catch {
    // even if the server call fails, clear locally
  } finally {
    clearTokens();
    clearPlatformToken();
  }
}

export async function logoutAll(): Promise<void> {
  const refreshToken = getRefreshToken();
  try {
    await apiRequest("/auth/logout-all", { method: "POST", body: { refreshToken } });
  } finally {
    clearTokens();
  }
}

export async function verifyOtp(
  input: VerifyOtpInput
): Promise<VerifyOtpResponse> {
  return apiRequest<VerifyOtpResponse>(
    "/auth/verify-otp",
    {
      method: "POST",

      headers: {
        Authorization: `Bearer ${input.token}`,
      },

      body: {
        code: input.code,
      },

      auth: false,
    }
  );
}

export async function resendOtp(
  input: ResendOtpInput
): Promise<ResendOtpResponse> {
  return apiRequest<ResendOtpResponse>(
    "/auth/resend-otp",
    {
      method: "POST",

      headers: {
        Authorization: `Bearer ${input.token}`,
      },

      auth: false,
    }
  );
}

/* ── multi-factor authentication — AC-002 ─────────────────────────────────
 *
 * The challenge calls carry the short-lived `mfaToken` from a sign-in that is
 * still owed a second factor, not an access token: the account has no session
 * yet, which is the whole point of the state.
 */

export interface MfaEnrolmentOffer {
  secret: string;
  uri: string;
}

export interface MfaStatus {
  enrolled: boolean;
  enrolledAt: string | null;
  enrolmentPending: boolean;
  required: boolean;
  requiredBecause: string | null;
  remainingRecoveryCodes: number;
}

/** Answer a challenge with an authenticator code or a recovery code. */
export async function verifyMfaChallenge(
  mfaToken: string,
  code: string
): Promise<AuthResponse> {
  const data = await apiRequest<AuthResponse>("/auth/mfa/challenge/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${mfaToken}` },
    body: { code },
    auth: false,
  });
  // A challenge completes into what its sign-in page may open, or not at
  // all: checked before anything is stored.
  await refuseUnlessAllowed(data, getSignInIntent());
  applyAuthTokens(data);
  return data;
}

/** Start enrolment from a challenge, for an account that has no session yet. */
export async function beginMfaEnrolmentFromChallenge(
  mfaToken: string
): Promise<MfaEnrolmentOffer> {
  return apiRequest<MfaEnrolmentOffer>("/auth/mfa/challenge/enroll", {
    method: "POST",
    headers: { Authorization: `Bearer ${mfaToken}` },
    auth: false,
  });
}

/** Confirm it, which also completes the sign-in the enrolment was blocking. */
export async function confirmMfaEnrolmentFromChallenge(
  mfaToken: string,
  code: string
): Promise<{ recoveryCodes: string[]; auth: AuthResponse }> {
  const data = await apiRequest<{ recoveryCodes: string[]; auth: AuthResponse }>(
    "/auth/mfa/challenge/confirm",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${mfaToken}` },
      body: { code },
      auth: false,
    }
  );
  // Checked before the session is stored and before the recovery codes are
  // shown, so a refused session never sits in storage behind that screen.
  await refuseUnlessAllowed(data.auth, getSignInIntent());
  applyAuthTokens(data.auth);
  return data;
}

export async function fetchMfaStatus(): Promise<MfaStatus> {
  return apiRequest<MfaStatus>("/auth/mfa");
}

export async function beginMfaEnrolment(): Promise<MfaEnrolmentOffer> {
  return apiRequest<MfaEnrolmentOffer>("/auth/mfa/enroll", { method: "POST" });
}

export async function confirmMfaEnrolment(code: string): Promise<{ recoveryCodes: string[] }> {
  return apiRequest<{ recoveryCodes: string[] }>("/auth/mfa/confirm", {
    method: "POST",
    body: { code },
  });
}

/**
 * Turn the second factor off.
 *
 * Requires a current code, because someone who has walked up to an unlocked
 * screen must not be able to remove the control that would have stopped them.
 * The server refuses outright for an account whose role requires MFA (AC-002),
 * which is why the settings screen does not offer this to a privileged user.
 */
export async function disableMfa(code: string): Promise<{ disabled: boolean }> {
  return apiRequest<{ disabled: boolean }>("/auth/mfa/disable", {
    method: "POST",
    body: { code },
  });
}

export async function regenerateMfaRecoveryCodes(
  code: string
): Promise<{ recoveryCodes: string[] }> {
  return apiRequest<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes", {
    method: "POST",
    body: { code },
  });
}

export async function createWorkspace(
  input: CreateWorkspaceInput
): Promise<CreateWorkspaceResponse> {
  const data =
    await apiRequest<CreateWorkspaceResponse>(
      "/auth/create-workspace",
      {
        method: "POST",

        headers: {
          Authorization: `Bearer ${input.token}`,
        },

        body: {
          tenantName: input.tenantName,
          planCode: input.planCode,
        },

        auth: false,
      }
    );

  // Creating a workspace makes this account its Owner: a console flow by
  // definition, whatever page this tab last signed in from.
  setSignInIntent("CONSOLE");

  // AC-002: creating a workspace makes this account an Admin, so the response
  // may be an MFA enrolment challenge rather than a session. Store whatever
  // tokens it did carry and let the caller route on the state.
  applyAuthTokens(data as unknown as AuthResponse);

  return data;
}

// Accept a pending invitation for a just-registered account. Authenticated
// with the pending token (no tenant session exists yet). Returns the same
// session shape as createWorkspace — membership.role is ADMIN or MEMBER.
export async function joinWorkspace(
  input: JoinWorkspaceInput
): Promise<CreateWorkspaceResponse> {
  // Accepting an invitation joins in what the flow's sign-in page may open:
  // Member from /login, a console from /login/admin. The server refuses
  // anything else, and so does the check below.
  const intent = input.workspace ?? getSignInIntent();
  const data = await apiRequest<CreateWorkspaceResponse>(
    "/auth/join-workspace",
    {
      method: "POST",

      headers: {
        Authorization: `Bearer ${input.token}`,
      },

      body: {
        membershipId: input.membershipId,
        ...(intent ? { workspace: intent } : {}),
      },

      auth: false,
    }
  );

  await refuseUnlessAllowed(data as unknown as AuthResponse, intent);

  // The join response is { state, session: { accessToken, ... } } — it is NOT
  // flattened the way /auth/login is, so reading data.accessToken off the top
  // level got undefined and stored the string "undefined" as the session. It
  // read as signed in, so the join redirected to the workspace, and there the
  // shell asked /auth/me with `Bearer undefined`: an admin joiner bounced
  // straight back to sign-in, a member joiner sat on a spinner. Both had done
  // everything right, and neither symptom pointed here.
  //
  // applyAuthTokens is the helper that already copes with every shape the API
  // uses; createWorkspace beside it has always called it.
  applyAuthTokens(data as unknown as AuthResponse);

  return data;
}
export async function forgotPassword(
  input: ForgotPasswordInput
): Promise<MessageResponse> {
  return apiRequest<MessageResponse>("/auth/forgot-password", {
    method: "POST",
    body: input,
    auth: false,
  });
}

export async function resetPassword(
  input: ResetPasswordInput
): Promise<MessageResponse> {
  return apiRequest<MessageResponse>("/auth/reset-password", {
    method: "POST",
    body: input,
    auth: false,
  });
}

/**
 * Re-enter your password to authorise one high-risk action — AC-003.
 *
 * Deliberately not stored anywhere. The point of step-up is freshness: an
 * access token proves who you are for hours, and RBAC §2 wants evidence that
 * the person at the keyboard is still the account holder *at action time*.
 * Keeping the result would turn it into a second long-lived credential and
 * undo the control.
 */
export async function requestStepUp(password: string): Promise<string> {
  const data = await apiRequest<{ stepUpToken: string; expiresIn: string }>(
    "/auth/step-up",
    { method: "POST", body: { password } }
  );
  if (!data?.stepUpToken) throw new Error("The server did not return a step-up token.");
  return data.stepUpToken;
}

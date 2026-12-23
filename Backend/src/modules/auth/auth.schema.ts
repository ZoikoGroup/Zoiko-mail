import { z } from "zod";

export const registerSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128),
  displayName: z.string().trim().min(1).max(120),
});

export const createWorkspaceSchema = z.object({
  tenantName: z.string().trim().min(1).max(120),
  planCode: z.string().trim().min(1).max(64).default("free"),
});

/**
 * Which sign-in page the request came from (see SignInIntent).
 *
 *   MEMBER   the main /login page: opens the Member workspace or is refused
 *            (MEMBER_ACCESS_DENIED); never a console.
 *   CONSOLE  the admin sign-in, /login/admin: opens the role's own Owner,
 *            Admin or Support console, or the staff console, or is refused
 *            (CONSOLE_ACCESS_DENIED); never the Member workspace.
 *
 * Neither value can raise what a sign-in opens: CONSOLE only ever yields the
 * console the role and the admin's Workspace Access setting already allow.
 */
const requestedWorkspace = z.enum(["MEMBER", "CONSOLE"]).optional();

/**
 * "Remember me for 30 days" on the sign-in page. Ticked, the session (refresh
 * token) lasts JWT_REFRESH_REMEMBER_EXPIRES_IN instead of the default
 * JWT_REFRESH_EXPIRES_IN. Absent means unticked.
 */
const rememberMe = z.boolean().optional();

export const loginSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z.string().min(1),
  tenantId: z.string().uuid().optional(),
  workspace: requestedWorkspace,
  rememberMe: rememberMe,
});

/**
 * Google login schema.
 *
 * `workspace: "MEMBER"` from the Member sign-in page, absent from the console
 * sign-in. The Member workspace used to be email-and-password only (decision
 * of 14 Oct 2026); that was reversed on 22 Dec 2026 when the main sign-in page
 * became Member-only with Google and Microsoft on it. The same Member-access
 * check applies whichever way the person proved who they are.
 */
export const googleLoginSchema = z.object({
  idToken: z.string().min(1),
  workspace: requestedWorkspace,
  rememberMe: rememberMe,
});

/**
 * Microsoft login schema: the ID token the browser obtained from the
 * Microsoft identity platform (authorization code + PKCE). Same workspace
 * rule as Google.
 */
export const microsoftLoginSchema = z.object({
  idToken: z.string().min(1).max(20_000),
  workspace: requestedWorkspace,
  rememberMe: rememberMe,
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

export const logoutSchema = z.object({
  refreshToken: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
});

export const resetPasswordSchema = z.object({
  email: z.string().email().transform((value) => value.toLowerCase()),
  code: z.string().regex(/^\d{4,10}$/, "Code must be 4–10 digits"),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128),
});

// POST /auth/select-workspace body: pick a tenant from the WORKSPACE_SELECTION
// response using the short-lived selection token issued by /auth/login.
export const selectWorkspaceSchema = z.object({
  selectionToken: z.string().min(1),
  tenantId: z.string().uuid(),
});

// POST /auth/join-workspace body: accept a pending invitation for the newly
// registered (and now email-verified) user, authenticated by pending token.
export const joinWorkspaceSchema = z.object({
  membershipId: z.string().uuid(),
  // Set when the join continues a Member sign-in: the joined session opens
  // the Member workspace or none, never the role's console.
  workspace: requestedWorkspace,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type SelectWorkspaceInput = z.infer<typeof selectWorkspaceSchema>;
export type JoinWorkspaceInput = z.infer<typeof joinWorkspaceSchema>;
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;
export type MicrosoftLoginInput = z.infer<typeof microsoftLoginSchema>;

/** Re-entering the password for a high-risk action (Security §5, AC-003). */
export const stepUpSchema = z.object({
  password: z.string().min(1).max(200),
});

/**
 * A second factor — AC-002.
 *
 * One field for both a six-digit code and a recovery code: a locked-out user
 * should not have to work out which screen they need, and the server can tell
 * the two apart perfectly well.
 */
export const mfaCodeSchema = z.object({
  code: z.string().trim().min(6).max(20),
});
export type MfaCodeInput = z.infer<typeof mfaCodeSchema>;

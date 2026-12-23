/**
 * The two sign-in pages and the rule that keeps them apart.
 *
 *   /login        Member sign-in. Opens the Member workspace (webmail) and
 *                 nothing else, and only for an account whose mailbox the
 *                 workspace administrator has given Member access.
 *   /login/admin  Console sign-in for Owners, Admins and Zoiko staff: MFA,
 *                 role-based routing, workspace creation.
 *
 * The server enforces the rule: POST /auth/* with `workspace: "MEMBER"`
 * answers a Member session or 403 MEMBER_ACCESS_DENIED, and with
 * `workspace: "CONSOLE"` an Owner, Admin, Support or staff console or 403
 * CONSOLE_ACCESS_DENIED. This module is the client half: it remembers which
 * page a sign-in started on, for the steps that follow it on other routes
 * (workspace picker, second factor, invitation), and refuses any result the
 * page may not open, so a console session is never stored or routed to from
 * /login and a Member session never from /login/admin.
 */
import type { AuthResponse } from "./auth-api";

export const MEMBER_SIGN_IN_PATH = "/login";
export const CONSOLE_SIGN_IN_PATH = "/login/admin";

export type SignInIntent = "MEMBER" | "CONSOLE";

const INTENT_KEY = "zoiko.signin_intent";

/** Recorded when a sign-in (password, Google, Microsoft, registration) starts. */
export function setSignInIntent(intent: SignInIntent): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(INTENT_KEY, intent);
  } catch {
    /* storage unavailable: the server still enforces the rule */
  }
}

export function getSignInIntent(): SignInIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const value = sessionStorage.getItem(INTENT_KEY);
    return value === "MEMBER" || value === "CONSOLE" ? value : null;
  } catch {
    return null;
  }
}

/** True while the current sign-in flow started on the Member sign-in page. */
export function isMemberSignIn(): boolean {
  return getSignInIntent() === "MEMBER";
}

/**
 * The workspace a session was opened for, as the server reported it.
 *
 * Two response shapes have to be read: /auth/login flattens the session onto
 * the top level, while /auth/select-workspace and /auth/join-workspace return
 * the state verbatim with the session one level down. The string check
 * disambiguates a genuine name collision: on suspended states `workspace` is
 * an object describing the tenant, not a scope.
 */
export function sessionWorkspace(data: AuthResponse): string | undefined {
  const nested = (data as { session?: { workspace?: unknown } }).session?.workspace;
  if (typeof nested === "string") return nested;
  return typeof data.workspace === "string" ? data.workspace : undefined;
}

export const MEMBER_REFUSALS = {
  noMemberAccess:
    "This account doesn't have access to the Member workspace. Ask your workspace administrator to enable it. Owners and admins can sign in to their console from the admin sign-in page.",
  noWorkspace:
    "This account isn't a member of any Zoiko Mail workspace yet. Ask your workspace administrator for an invitation.",
  staff: "Zoiko staff accounts can't sign in to the Member workspace. Use the staff sign-in instead.",
} as const;

/**
 * Why this result of a Member sign-in must not be used, or null when it may.
 *
 * Only outcomes that hold or lead to a non-Member session are refused: a
 * staff console, a session for any other workspace, and the no-workspace and
 * unverified-registration states, which lead on to creating a workspace (the
 * Owner console). A workspace picker, a second-factor challenge, an invitation
 * or a suspended account opens nothing yet; whatever it resolves to comes back
 * through this check again.
 */
export function memberSignInRefusal(data: AuthResponse): string | null {
  switch (data.state) {
    case "STAFF_CONSOLE":
      return MEMBER_REFUSALS.staff;
    case "NO_WORKSPACE":
    case "EMAIL_VERIFICATION_REQUIRED":
      return MEMBER_REFUSALS.noWorkspace;
    case "SIGNED_IN":
      return sessionWorkspace(data) === "MEMBER" ? null : MEMBER_REFUSALS.noMemberAccess;
    default:
      // /auth/login flattens SIGNED_IN: tokens on the top level, no `state`.
      if (!data.state && (data.accessToken || data.platformToken)) {
        if (data.platformToken) return MEMBER_REFUSALS.staff;
        return sessionWorkspace(data) === "MEMBER" ? null : MEMBER_REFUSALS.noMemberAccess;
      }
      return null;
  }
}

/** True while the current sign-in flow started on the admin sign-in page. */
export function isConsoleSignIn(): boolean {
  return getSignInIntent() === "CONSOLE";
}

export const CONSOLE_REFUSALS = {
  memberOnly:
    "This account doesn't have access to an admin console. To open your mailbox, use the Member sign-in page instead.",
} as const;

/**
 * Why this result of an admin-console sign-in must not be used, or null when
 * it may. The mirror of memberSignInRefusal: only a session for the Member
 * workspace is refused. A staff console, an Owner, Admin or Support session,
 * and the states that lead to creating a workspace (its Owner console) all
 * belong to this page.
 */
export function consoleSignInRefusal(data: AuthResponse): string | null {
  if (data.state === "SIGNED_IN") {
    return sessionWorkspace(data) === "MEMBER" ? CONSOLE_REFUSALS.memberOnly : null;
  }
  // /auth/login flattens SIGNED_IN: tokens on the top level, no `state`.
  if (!data.state && data.accessToken && !data.platformToken) {
    return sessionWorkspace(data) === "MEMBER" ? CONSOLE_REFUSALS.memberOnly : null;
  }
  return null;
}

/**
 * The refusal for whichever page the current flow started on, or null. A flow
 * with no recorded page (an old tab, a direct deep link) is left to the server.
 */
export function signInRefusal(data: AuthResponse): string | null {
  const intent = getSignInIntent();
  if (intent === "MEMBER") return memberSignInRefusal(data);
  if (intent === "CONSOLE") return consoleSignInRefusal(data);
  return null;
}

const CONSOLE_PATH_PREFIXES = ["/owner", "/admin", "/support", "/staff"];

/**
 * Where to send someone who has to sign in (again).
 *
 * A workspace scope or a pathname says which page they came from; failing
 * that, the page their last sign-in in this tab started on. Member and
 * anything unknown go to the Member sign-in, the default for most people.
 */
export function signInPath(hint?: string | null): string {
  if (hint === "MEMBER") return MEMBER_SIGN_IN_PATH;
  if (hint === "OWNER" || hint === "ADMIN" || hint === "SUPPORT") return CONSOLE_SIGN_IN_PATH;
  if (hint && CONSOLE_PATH_PREFIXES.some((prefix) => hint === prefix || hint.startsWith(`${prefix}/`))) {
    return CONSOLE_SIGN_IN_PATH;
  }
  return getSignInIntent() === "CONSOLE" ? CONSOLE_SIGN_IN_PATH : MEMBER_SIGN_IN_PATH;
}

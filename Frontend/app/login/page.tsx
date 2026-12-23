"use client";

import AuthScreen from "@/components/auth/AuthScreen";

/**
 * The Zoiko Mail sign-in: the Member workspace only.
 *
 * Every method on this page (password, Google, Microsoft) asks the server for
 * the Member workspace, which answers with a Member session or refuses an
 * account whose mailbox has no Member access. Owners, Admins and Zoiko staff
 * sign in to their consoles at /login/admin.
 */
export default function MemberSignInPage() {
  return <AuthScreen audience="member" />;
}

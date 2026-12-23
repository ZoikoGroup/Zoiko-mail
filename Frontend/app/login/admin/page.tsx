"use client";

import AuthScreen from "@/components/auth/AuthScreen";

/**
 * The console sign-in for Owners, Admins and Zoiko staff: MFA, role-based
 * routing to the console the account may open, registration and invitations.
 * The Member workspace has its own sign-in at /login.
 */
export default function ConsoleSignInPage() {
  return <AuthScreen audience="console" />;
}

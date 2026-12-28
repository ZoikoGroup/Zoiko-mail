import { env } from "../../config/env.js";

/**
 * The fixed parts of the public chatbot: topics, destinations and the four
 * getting-started routes. The *facts* it states are not here — they are
 * reviewed content in the database.
 */

export const PUBLIC_LOCALES = [{ tag: "en-US", label: "English (United States)", direction: "ltr" }] as const;
export const DEFAULT_LOCALE = "en-US";

export const GUIDE_TOPICS = [
  { id: "features", label: "Features", description: "What Zoiko Mail does" },
  { id: "getting-started", label: "Getting started", description: "Workspaces and invitations" },
  { id: "connections", label: "Connecting email", description: "How existing mailboxes connect" },
  { id: "domains", label: "Domains and DNS", description: "Using your own domain" },
  { id: "account", label: "Signing in", description: "Passwords, verification and access" },
  { id: "security", label: "Security", description: "Staying safe" },
] as const;

export const CLAIM_TOPICS = [
  { id: "security-controls", label: "Security controls" },
  { id: "email-authentication", label: "Email authentication" },
  { id: "privacy", label: "Privacy" },
  { id: "ai-controls", label: "AI controls" },
  { id: "assurance", label: "Certifications and reports" },
] as const;

export const GUIDE_TOPIC_IDS: string[] = GUIDE_TOPICS.map((t) => t.id);
export const CLAIM_TOPIC_IDS: string[] = CLAIM_TOPICS.map((t) => t.id);

export const LINK_KEYS = [
  "sign_in",
  "create_workspace",
  "accept_invitation",
  "help_center",
  "privacy_notice",
  "terms",
  "accessibility",
  "contact_support",
  "contact_sales",
  "pricing",
] as const;
export type LinkKey = (typeof LINK_KEYS)[number];

/**
 * Where a link key goes. A visitor or an article only ever names a key; the
 * address is built here, so nothing outside this file can produce one.
 */
export function linkDestination(key: LinkKey): { label: string; url: string } | null {
  const page = (label: string, path: string) => ({ label, url: new URL(path, env.APP_URL).toString() });
  switch (key) {
    case "sign_in":
      return page("Sign in to Zoiko Mail", "/login");
    case "create_workspace":
      return page("Open secure sign-up", "/login/admin?step=register");
    case "accept_invitation":
      return page("Register with your invited email", "/login?step=register");
    case "help_center":
      return page("Zoiko Mail help page", "/help");
    case "privacy_notice":
      return page("Privacy policy", "/privacy");
    case "terms":
      return page("Terms of service", "/terms");
    case "accessibility":
      return page("Accessibility", "/accessibility");
    case "contact_support":
      return { label: `Email ${env.PUBLIC_ALET_SUPPORT_EMAIL}`, url: `mailto:${env.PUBLIC_ALET_SUPPORT_EMAIL}` };
    case "contact_sales":
      return env.PUBLIC_ALET_SALES_EMAIL
        ? { label: `Email ${env.PUBLIC_ALET_SALES_EMAIL}`, url: `mailto:${env.PUBLIC_ALET_SALES_EMAIL}` }
        : null;
    case "pricing":
      return env.PUBLIC_ALET_PRICING_URL ? { label: "Plans and pricing", url: env.PUBLIC_ALET_PRICING_URL } : null;
  }
}

/** Whether this deployment can actually carry out what a route describes. */
export const CAPABILITIES: Record<string, () => boolean> = {
  workspace_signup: () => true,
  invitations: () => true,
  existing_email: () =>
    (env.FLAG_CONNECTOR_GMAIL_ENABLED &&
      Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI)) ||
    (env.FLAG_CONNECTOR_M365_ENABLED &&
      Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET && env.MICROSOFT_REDIRECT_URI)),
  custom_domain: () => env.FLAG_CUSTOM_DOMAIN_ENABLED,
};

/** The four getting-started routes, in the order the design fixes. */
export const ONBOARDING_ROUTES: Array<{
  id: string;
  title: string;
  description: string;
  guideKey: string;
  capability: string;
  linkKey: LinkKey;
}> = [
  {
    id: "create_workspace",
    title: "Create an organization workspace",
    description: "Set up Zoiko Mail for a new team",
    guideKey: "create-a-workspace",
    capability: "workspace_signup",
    linkKey: "create_workspace",
  },
  {
    id: "accept_invitation",
    title: "Accept an invitation",
    description: "Join a workspace that invited you",
    guideKey: "accept-an-invitation",
    capability: "invitations",
    linkKey: "accept_invitation",
  },
  {
    id: "connect_email",
    title: "Connect existing email",
    description: "See how connection setup works",
    guideKey: "connect-existing-email",
    capability: "existing_email",
    linkKey: "sign_in",
  },
  {
    id: "use_domain",
    title: "Use a custom domain",
    description: "Learn what you need before you start",
    guideKey: "use-your-own-domain",
    capability: "custom_domain",
    linkKey: "sign_in",
  },
];

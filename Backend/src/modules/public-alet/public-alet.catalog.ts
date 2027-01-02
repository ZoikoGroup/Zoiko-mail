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
  { id: "getting-started", label: "Get started", description: "Workspace, invited members" },
  { id: "connections", label: "Connect email", description: "Using a mailbox you already have" },
  { id: "domains", label: "Domains & DNS", description: "SPF, DKIM and DMARC" },
  { id: "mail", label: "Using Mail", description: "Write, find and organize email" },
  { id: "calendar", label: "Calendar", description: "Events, invitations and booking" },
  { id: "work", label: "Tasks, contacts and Alet", description: "Tasks, people and the Work Graph" },
  { id: "workspace", label: "Your workspace", description: "Roles and inviting people" },
  { id: "account", label: "Account and sign-in", description: "Passwords, verification and storage" },
  { id: "security", label: "Security & privacy", description: "Public policy and safety" },
  { id: "troubleshooting", label: "Troubleshooting", description: "Sending and receiving" },
  { id: "moving", label: "Bringing your email", description: "Preparing to connect, move or host" },
] as const;

export const CLAIM_TOPICS = [
  { id: "security-controls", label: "Security controls" },
  { id: "email-authentication", label: "Email authentication" },
  { id: "privacy", label: "Privacy" },
  { id: "ai-controls", label: "AI controls" },
  { id: "assurance", label: "Certifications and reports" },
  { id: "resilience", label: "Resilience and continuity" },
  { id: "architecture", label: "How the service is built" },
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
  "contact_privacy",
  "status_page",
  "pricing",
  "product_page",
  "contact_page",
  "report_abuse",
  "spf_standard",
  "dkim_standard",
  "dmarc_standard",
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
    case "contact_privacy":
      return env.PUBLIC_ALET_PRIVACY_EMAIL
        ? { label: `Email ${env.PUBLIC_ALET_PRIVACY_EMAIL}`, url: `mailto:${env.PUBLIC_ALET_PRIVACY_EMAIL}` }
        : null;
    case "status_page":
      return env.PUBLIC_ALET_STATUS_URL ? { label: "Official status page", url: env.PUBLIC_ALET_STATUS_URL } : null;
    case "pricing":
      return env.PUBLIC_ALET_PRICING_URL ? { label: "Plans and pricing", url: env.PUBLIC_ALET_PRICING_URL } : null;
    case "product_page":
      return env.PUBLIC_ALET_PRODUCT_URL ? { label: "Zoiko Mail product page", url: env.PUBLIC_ALET_PRODUCT_URL } : null;
    case "contact_page":
      return env.PUBLIC_ALET_CONTACT_URL ? { label: "Zoiko Mail contact page", url: env.PUBLIC_ALET_CONTACT_URL } : null;
    case "report_abuse":
      return env.PUBLIC_ALET_ABUSE_URL ? { label: "Report abuse or a security problem", url: env.PUBLIC_ALET_ABUSE_URL } : null;
    case "spf_standard":
      return { label: "SPF standard, RFC 7208 (rfc-editor.org)", url: "https://www.rfc-editor.org/rfc/rfc7208" };
    case "dkim_standard":
      return { label: "DKIM standard, RFC 6376 (rfc-editor.org)", url: "https://www.rfc-editor.org/rfc/rfc6376" };
    case "dmarc_standard":
      return { label: "DMARC standard, RFC 9989 (rfc-editor.org)", url: "https://www.rfc-editor.org/rfc/rfc9989" };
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
  outside_sending: () => env.FLAG_OUTBOUND_SENDING_ENABLED,
};
export const CAPABILITY_IDS = Object.keys(CAPABILITIES);
export const capabilitiesOn = () => CAPABILITY_IDS.filter((id) => CAPABILITIES[id]!());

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
    description: "Start with account and team setup",
    guideKey: "create-a-workspace",
    capability: "workspace_signup",
    linkKey: "create_workspace",
  },
  {
    id: "accept_invitation",
    title: "Join an existing workspace",
    description: "Use a valid invitation and assigned role",
    guideKey: "accept-an-invitation",
    capability: "invitations",
    linkKey: "accept_invitation",
  },
  {
    id: "connect_email",
    title: "Connect existing business email",
    description: "Learn about provider compatibility",
    guideKey: "connect-existing-email",
    capability: "existing_email",
    linkKey: "sign_in",
  },
  {
    id: "use_domain",
    title: "Set up a custom-domain mailbox",
    description: "Review prerequisites and availability",
    guideKey: "use-your-own-domain",
    capability: "custom_domain",
    linkKey: "sign_in",
  },
];

/** Who writes the answers: Groq only. Its free models are asked in this order. */
export const aiProvider = () => ({
  apiKey: env.GROQ_API_KEY,
  models: [...new Set([env.GROQ_MODEL, ...env.GROQ_SPARE_MODEL.split(",")].map((m) => m.trim()).filter(Boolean))],
  baseURL: "https://api.groq.com/openai/v1",
});

/** Whether AI answers are set up here. Staff can still stop them. */
export const aiConfigured = () =>
  env.PUBLIC_ALET_AI_ENABLED && Boolean(aiProvider().apiKey) && env.PUBLIC_ALET_SESSION_MINUTES !== undefined;

/**
 * Part of every query for what visitors may read. In production, only what a
 * named person approved. Elsewhere the local demo wording may be shown, marked
 * as not reviewed.
 */
export const reviewedHere = () => (env.NODE_ENV === "production" ? { approvedByUserId: { not: null } } : {});

/** A public answer must rest on published wording, so this is for development only. */
export const writingHelpOn = () => env.PUBLIC_ALET_WRITING_HELP && env.NODE_ENV !== "production";

/** Speaking a question, and hearing the answer. The browser does the listening. */
export const voiceOn = () => env.PUBLIC_ALET_VOICE_ENABLED ?? env.NODE_ENV !== "production";

/** Daily totals of use. They hold nothing about a visitor, but Privacy has to agree to them first. */
export const countsOn = () => env.PUBLIC_ALET_USAGE_COUNTS ?? env.NODE_ENV !== "production";

/** Everything that may be counted. Nothing else is accepted, so no words can get in. */
export const USAGE_EVENTS = [
  "widget_open", "widget_close", "widget_error",
  "quick_explore", "quick_plans", "quick_trust", "quick_contact",
  "topic_open", "guide_open", "source_open", "search_none",
  "question_sent", "question_blocked", "answer_stopped", "answer_failed",
  "answer_grounded", "answer_guide", "answer_unverified", "answer_clarify", "answer_screen", "answer_other",
  "plans_open", "plans_compared", "status_open", "moving_open", "start_open", "problem_open", "problem_solved", "problem_escalated",
  "contact_open", "form_start", "form_review", "form_sent", "form_failed", "form_unknown",
  "rating_yes", "rating_no", "report_start", "report_sent", "report_failed", "voice_used",
] as const;

/** Guided help for a problem, in the order the design fixes. */
export const PROBLEM_ROUTES = [
  { id: "sending", title: "Messages are not sending", description: "Understand common causes and next steps", guideKey: "cannot-send", component: "sending" },
  { id: "receiving", title: "I am not receiving email", description: "Review filters, routing and basic checks", guideKey: "cannot-receive", component: "receiving" },
  { id: "connecting", title: "Account or email app connection", description: "Learn about approved connection guidance", guideKey: "cannot-connect", component: "mailbox-connection" },
  { id: "authentication", title: "SPF, DKIM, DMARC or custom domain", description: "Find verified authentication resources", guideKey: "domain-authentication", component: null },
] as const;

/** Three different things, never called "integration" together. */
export const MOVE_GOALS = [
  { id: "connect", title: "Connect an inbox", description: "Use an existing email service alongside Zoiko Mail", guideKey: "prepare-to-connect" },
  { id: "migrate", title: "Move existing email", description: "Understand migration scope and preparation", guideKey: "prepare-to-migrate" },
  { id: "host", title: "Set up a domain", description: "Explore DNS, identities and mail hosting", guideKey: "prepare-to-host" },
] as const;

export const PROVIDERS = [
  { id: "gmail", label: "Gmail (personal)" },
  { id: "google-workspace", label: "Google Workspace" },
  { id: "microsoft-365", label: "Microsoft 365" },
  { id: "outlook-com", label: "Outlook.com (personal)" },
  { id: "zoho-mail", label: "Zoho Mail" },
  { id: "other", label: "Other / IMAP" },
] as const;

/**
 * Whether this deployment can do what a published record says. Moving old mail
 * is not something the app does by itself, so only the record speaks for it.
 */
export function goalReady(goal: string, provider: string): boolean {
  if (goal === "migrate") return true;
  if (goal === "host") return env.FLAG_CUSTOM_DOMAIN_ENABLED;
  if (provider === "gmail" || provider === "google-workspace") {
    return env.FLAG_CONNECTOR_GMAIL_ENABLED && Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI);
  }
  if (provider === "microsoft-365" || provider === "outlook-com") {
    return env.FLAG_CONNECTOR_M365_ENABLED && Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET && env.MICROSOFT_REDIRECT_URI);
  }
  return false; // No connector exists for anybody else.
}

export const COMPONENTS = [
  { id: "sending", label: "Mail sending" },
  { id: "receiving", label: "Mail receiving" },
  { id: "mailbox-connection", label: "Mailbox connection" },
  { id: "chat-help", label: "Chat and public help" },
  { id: "web-app", label: "Web app" },
  { id: "sign-in", label: "Signing in" },
  { id: "calendar-contacts", label: "Calendar and contacts" },
] as const;

export const FORM_KINDS = ["SUPPORT", "SECURITY", "SALES", "PRIVACY"] as const;
export type FormKind = (typeof FORM_KINDS)[number];
export type FormField = "email" | "name" | "organization" | "teamSize" | "message";
export const TEAM_SIZES = ["1–10", "11–50", "51–200", "201–1000", "More than 1000"] as const;

/**
 * What each form asks and what sending it means. Changing anything here
 * changes the form's version, so a review made before the change is refused.
 */
export const FORMS: Record<
  FormKind,
  {
    title: string;
    intro: string;
    categories: Array<{ id: string; label: string }>;
    fields: Array<{ id: FormField; required: boolean }>;
    consent: string;
    /** Wording of the separate product-updates choice, where one may be offered. */
    marketing: string | null;
  }
> = {
  SUPPORT: {
    title: "Ask the support team",
    intro: "This sends a request. It does not open a live chat, and no one can see your inbox from here.",
    categories: [
      { id: "using", label: "Using Zoiko Mail" },
      { id: "sending-receiving", label: "Sending or receiving email" },
      { id: "connecting", label: "Connecting a mailbox or domain" },
      { id: "sign-in", label: "Signing in" },
      { id: "other", label: "Something else" },
    ],
    fields: [
      { id: "email", required: true },
      { id: "name", required: false },
      { id: "message", required: true },
    ],
    consent: "I agree to share the information shown above with the Zoiko Mail support team to respond to this request.",
    marketing: null,
  },
  SECURITY: {
    title: "Ask for security information",
    intro: "Use this for a security or compliance review. Please leave out incident details, passwords and keys. Some assurance documents require human review before they can be shared.",
    categories: [
      { id: "security-review", label: "Security questionnaire or review" },
      { id: "certifications", label: "Certifications and reports" },
      { id: "data-protection", label: "Data protection" },
      { id: "email-authentication", label: "Email authentication" },
      { id: "resilience", label: "Resilience and continuity" },
      { id: "architecture", label: "Architecture" },
      { id: "other", label: "Something else" },
    ],
    fields: [
      { id: "email", required: true },
      { id: "name", required: false },
      { id: "organization", required: false },
      { id: "message", required: true },
    ],
    consent: "I agree to share the information shown above with the Zoiko Mail team to respond to this request.",
    marketing: null,
  },
  SALES: {
    title: "Ask the sales team",
    intro: "This sends a demo or sales request; it does not book a meeting time.",
    categories: [
      { id: "demo", label: "Request a product demo" },
      { id: "sales-question", label: "Ask a sales question" },
      { id: "enterprise", label: "Larger organizations" },
      { id: "migration", label: "Help with moving email" },
    ],
    fields: [
      { id: "email", required: true },
      { id: "name", required: false },
      { id: "organization", required: false },
      { id: "teamSize", required: false },
      { id: "message", required: false },
    ],
    consent: "I agree to share these details with the Zoiko Mail sales team to respond to this request.",
    marketing:
      "I’d also like to receive product updates by email. This is separate, and not needed for a reply. I can stop them with a privacy request.",
  },
  PRIVACY: {
    title: "Send a privacy request",
    intro: "This asks the team to act on data Zoiko Mail holds. It is not carried out straight away, and they may need to confirm who you are.",
    categories: [
      { id: "access", label: "Get a copy of my data" },
      { id: "erasure", label: "Delete my data" },
      { id: "restriction", label: "Limit how my data is used" },
      { id: "stop-updates", label: "Stop product updates" },
      { id: "other", label: "Another privacy question" },
    ],
    fields: [
      { id: "email", required: true },
      { id: "message", required: false },
    ],
    consent: "I agree to share the information shown above with the Zoiko Mail team to handle this privacy request.",
    marketing: null,
  },
};

/** Priority 0 is looked at first. Restricted reports are for super admins. */
export const REPORT_REASONS = [
  { id: "INCORRECT", label: "Incorrect information", priority: 1, restricted: false },
  { id: "OUTDATED", label: "Outdated information", priority: 1, restricted: false },
  { id: "IRRELEVANT", label: "Not relevant to my question", priority: 2, restricted: false },
  { id: "UNCLEAR", label: "Confusing or hard to follow", priority: 2, restricted: false },
  { id: "BROKEN_LINK", label: "Link or citation does not work", priority: 2, restricted: false },
  { id: "PRIVACY", label: "Privacy or personal-information concern", priority: 0, restricted: true },
  { id: "UNSAFE", label: "Unsafe or misleading guidance", priority: 0, restricted: true },
  { id: "OTHER", label: "Something else", priority: 2, restricted: false },
] as const;

/** Guides that are only true of a provider or domain once a record says so. */
export const RESTS_ON_RECORD: Record<string, (typeof MOVE_GOALS)[number]["id"]> = {
  "connect-existing-email": "connect",
  "prepare-to-connect": "connect",
  "use-your-own-domain": "host",
  "prepare-to-host": "host",
  "prepare-to-migrate": "migrate",
};

/** What came of a closed request or report. */
export const RESULTS = ["FIXED", "ANSWERED", "NO_CHANGE", "DUPLICATE", "INVALID"] as const;

/** What staff can stop at once. Links are separate: `link:<key>`. */
export const SCREENS = ["plans", "status", "moving", "problems", "start"] as const;
export const FEATURE_SWITCHES = ["chat", "ai", "feedback", ...SCREENS, ...FORM_KINDS.map((k) => `form:${k.toLowerCase()}`)];

export type ContentKind = "GUIDE" | "CLAIM" | "PLAN" | "CAPABILITY" | "NOTICE" | "HEALTH";
export const TOPICS: Record<ContentKind, Array<{ id: string; label: string }>> = {
  GUIDE: GUIDE_TOPICS.map(({ id, label }) => ({ id, label })),
  CLAIM: CLAIM_TOPICS.map(({ id, label }) => ({ id, label })),
  PLAN: [{ id: "plans", label: "Plans" }],
  CAPABILITY: MOVE_GOALS.map(({ id, title }) => ({ id, label: title })),
  NOTICE: [{ id: "incident", label: "Incident" }, { id: "maintenance", label: "Maintenance" }, { id: "information", label: "Information" }],
  HEALTH: [{ id: "health", label: "Service status" }],
};

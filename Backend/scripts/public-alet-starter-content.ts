import type { CreateContentInput } from "../src/modules/public-alet/public-alet.schema.js";

/**
 * Starter wording for the public chatbot, written from what the code does.
 *
 * DRAFTS. Nobody has approved these for publication: each one needs a content
 * owner to check it against production, and a second person to approve it.
 * There is deliberately nothing here about prices, certifications, uptime or
 * where data is stored, because no approved source for those exists.
 */
type Item = Omit<CreateContentInput, "body" | "expiresAt" | "displayRank"> & {
  displayRank?: number;
  body: Partial<CreateContentInput["body"]>;
};

export const STARTER_CONTENT: Item[] = [
  {
    key: "what-is-zoiko-mail",
    kind: "GUIDE",
    topic: "features",
    displayRank: 10,
    title: "What Zoiko Mail does",
    summary: "Business email that keeps track of the work behind it.",
    body: {
      paragraphs: [
        "Zoiko Mail brings email, calendar, tasks and contacts together in one workspace for your team.",
        "Its Work Graph keeps a record of what people have promised, what was decided and what is waiting on something else, linked to the messages behind each one.",
        "Each organization has its own workspace, and an administrator decides who can join it and what they can do.",
      ],
      linkKeys: ["create_workspace"],
      aliases: ["features", "overview", "product", "about", "email platform", "work graph"],
    },
    evidence: "Frontend/lib/help-content.ts (work-graph, tasks, contacts, calendar-basics); Backend/src/modules/workgraph.",
  },
  {
    key: "shared-team-inboxes",
    kind: "GUIDE",
    topic: "features",
    displayRank: 20,
    title: "Shared team inboxes",
    summary: "One address, such as support or sales, that a whole team can read.",
    body: {
      paragraphs: [
        "A shared inbox belongs to a team instead of one person. People who have been given access see it beside their own mail, with its own unread count.",
        "Those allowed to send from it can choose it as the sender when they write a message.",
      ],
      aliases: ["group mailbox", "team mailbox", "shared mailbox"],
    },
    evidence: "Frontend/lib/help-content.ts (shared-inboxes); Backend/tests/mail.shared-inboxes.test.ts.",
  },
  {
    key: "create-a-workspace",
    kind: "GUIDE",
    topic: "getting-started",
    displayRank: 10,
    title: "Create an organization workspace",
    summary: "Set up Zoiko Mail for a new team.",
    body: {
      paragraphs: ["Do this if your organization is not on Zoiko Mail yet. If a colleague already invited you, accept the invitation instead."],
      steps: [
        "Open secure sign-up using the button below.",
        "Enter your name and email address and choose a password.",
        "Type the code we email you to confirm the address is yours.",
        "Name your workspace. The person who creates a workspace becomes its owner.",
      ],
      warning: "Enter your password and the emailed code only on the sign-up page, never in this chat.",
      linkKeys: ["create_workspace"],
      aliases: ["sign up", "new account", "register", "start", "trial"],
    },
    evidence: "Backend/src/modules/auth createWorkspace; Backend/tests/auth.workspace-creator-role.test.ts; Frontend/components/auth/AuthScreen.tsx.",
  },
  {
    key: "accept-an-invitation",
    kind: "GUIDE",
    topic: "getting-started",
    displayRank: 20,
    title: "Accept an invitation",
    summary: "Join a workspace that has invited you.",
    body: {
      paragraphs: ["Your invitation decides which workspace you join and what you can do there. This chat cannot see or change invitations."],
      steps: [
        "Open the invitation email and choose the link in it.",
        "Sign in, or register with the same email address the invitation was sent to.",
        "Confirm the workspace you are joining.",
      ],
      warning: "Do not paste your invitation link here. If it has expired, ask the workspace administrator for a new one.",
      linkKeys: ["accept_invitation"],
      aliases: ["join team", "invite expired", "join workspace"],
    },
    evidence: "Backend/src/modules/membership/membership.service.ts; Backend/tests/invitation.claim.test.ts, invitation.account-state.test.ts.",
  },
  {
    key: "connect-existing-email",
    kind: "GUIDE",
    topic: "connections",
    displayRank: 10,
    title: "Connect an existing Gmail or Microsoft 365 mailbox",
    summary: "How connecting works, and what it does not do.",
    body: {
      paragraphs: [
        "Connecting lets Zoiko Mail read mail from a Gmail or Microsoft 365 mailbox you already have. Your mailbox stays with Google or Microsoft: connecting does not move or host your mail.",
      ],
      steps: [
        "Sign in to your Zoiko Mail workspace.",
        "Open Connected accounts and choose Google or Microsoft.",
        "Sign in on Google's or Microsoft's own page and review the access being requested.",
        "Return to Zoiko Mail and check that the account is listed as connected.",
      ],
      warning: "You sign in only on Google's or Microsoft's own page. Never type that password in this chat. Your organization may need to allow the connection first.",
      linkKeys: ["sign_in"],
      aliases: ["outlook", "gmail", "google workspace", "office 365", "exchange", "sync", "import"],
    },
    evidence: "Backend/src/modules/connector (read-only scopes); Backend/tests/gmail.connector.test.ts, m365.connector.test.ts. Confirm it is enabled in production.",
  },
  {
    key: "use-your-own-domain",
    kind: "GUIDE",
    topic: "domains",
    displayRank: 10,
    title: "What you need to use your own domain",
    summary: "Prepare before you start domain setup.",
    body: {
      paragraphs: [
        "To use your own domain you prove that you control it, then add the DNS records shown to you inside your workspace. The records are specific to you, so this chat cannot tell you what they are.",
      ],
      steps: [
        "Find out who manages your domain's DNS, and make sure you can sign in there.",
        "Write down your current mail (MX) records before you change anything.",
        "An owner or administrator adds the domain in the workspace and copies the records it shows.",
        "Add the records at your DNS provider, then check them from the workspace. DNS changes can take time to spread.",
      ],
      warning: "Changing MX records can stop mail arriving at your current provider. Plan the change with whoever manages your email.",
      linkKeys: ["sign_in"],
      aliases: ["custom domain", "dns", "mx", "spf", "dkim", "dmarc", "own domain"],
    },
    evidence: "Backend/src/modules/domain; Backend/tests/domain.test.ts, dns-records.test.ts. High risk: needs a mail engineer's review.",
  },
  {
    key: "forgot-your-password",
    kind: "GUIDE",
    topic: "account",
    displayRank: 10,
    title: "I forgot my password",
    summary: "Reset it from the sign-in page.",
    body: {
      steps: [
        "On the sign-in page, choose Forgot password.",
        "Enter your account email address.",
        "Enter the code we email you, then choose a new password.",
      ],
      paragraphs: ["If the email does not arrive within a few minutes, check your spam folder."],
      warning: "We will never ask for your password or code in this chat or by email.",
      linkKeys: ["sign_in"],
      aliases: ["reset password", "cannot sign in", "locked out", "login problem"],
    },
    evidence: "Frontend/app/help/page.tsx; Backend/tests/auth.account-security.test.ts.",
  },
  {
    key: "which-sign-in-page",
    kind: "GUIDE",
    topic: "account",
    displayRank: 20,
    title: "Which sign-in page should I use?",
    summary: "The main page opens your mailbox; the admin console has its own.",
    body: {
      paragraphs: [
        "The main sign-in page opens your mailbox. Use it for everyday email.",
        "Owners and administrators open their console from the admin console link below the sign-in form.",
      ],
      linkKeys: ["sign_in"],
      aliases: ["admin login", "member login", "access denied", "console"],
    },
    evidence: "Frontend/app/help/page.tsx; Backend/tests/member-login.test.ts.",
  },
  {
    key: "two-step-verification-code",
    kind: "GUIDE",
    topic: "account",
    displayRank: 30,
    title: "I'm asked for a code from an authenticator app",
    summary: "Some accounts need a second step at sign-in.",
    body: {
      paragraphs: [
        "Owner and administrator accounts can be protected with two-step verification. Open your authenticator app and enter the six-digit code for Zoiko Mail on the sign-in page.",
        "If you no longer have the app, use one of the recovery codes you saved when you set it up.",
      ],
      warning: "Enter the code only on the sign-in page, never in this chat.",
      linkKeys: ["sign_in"],
      aliases: ["mfa", "2fa", "two factor", "lost phone", "recovery code"],
    },
    evidence: "Frontend/app/help/page.tsx; Backend/tests/mfa.test.ts.",
  },
  {
    key: "stay-safe-from-phishing",
    kind: "GUIDE",
    topic: "security",
    displayRank: 10,
    title: "Spot a suspicious message",
    summary: "General advice that applies to any email.",
    body: {
      paragraphs: ["Be careful with a message that rushes you, asks for a password or code, or comes from an address that is not quite right."],
      steps: [
        "Do not open its links or attachments.",
        "Contact the sender another way to check it is real.",
        "Tell your workspace administrator.",
        "If you entered your password somewhere you should not have, change it straight away.",
      ],
      aliases: ["phishing", "scam", "spam", "hacked", "suspicious email"],
    },
    evidence: "General security guidance; makes no statement about Zoiko Mail controls.",
  },
  {
    key: "public-chat-privacy",
    kind: "CLAIM",
    topic: "privacy",
    displayRank: 10,
    title: "What this public chat can see",
    summary: "It has no access to mailboxes, accounts or workspaces.",
    body: {
      paragraphs: [
        "This chat shows published information only. It cannot open a mailbox, look up an account or see a workspace, even if you are signed in to Zoiko Mail in another tab.",
        "What you type is used to search our published guides. The chat does not save it.",
      ],
      linkKeys: ["privacy_notice"],
    },
    evidence: "Backend/src/modules/public-alet (no session or message storage; no tenant or mail imports); Backend/tests/public-alet.test.ts. Privacy must also confirm hosting and proxy logs.",
  },
  {
    key: "email-authentication-standards",
    kind: "CLAIM",
    topic: "email-authentication",
    displayRank: 10,
    title: "SPF, DKIM and DMARC",
    summary: "What they are, and how Zoiko Mail helps you check them.",
    body: {
      background: [
        "SPF lists the servers allowed to send mail for a domain. DKIM adds a signature that shows a message was not changed on the way. DMARC tells receiving servers what to do when those checks fail.",
      ],
      paragraphs: [
        "When an administrator adds a domain to a workspace, Zoiko Mail shows the DNS records to add and checks whether the MX, SPF, DKIM and DMARC records are in place.",
      ],
    },
    evidence: "Backend/src/modules/domain; Backend/tests/dns-records.test.ts, dns-security.test.ts. Confirm in production before publishing.",
  },
  {
    key: "alet-does-not-send-mail",
    kind: "CLAIM",
    topic: "ai-controls",
    displayRank: 10,
    title: "A person stays in charge of what is sent",
    summary: "The assistant inside Zoiko Mail prepares drafts; it does not send them.",
    body: {
      paragraphs: [
        "The assistant inside a Zoiko Mail workspace is separate from this public chat. It can prepare drafts and suggestions for a signed-in person to check, and it does not send email on its own.",
      ],
    },
    evidence: "Backend/tests/ai.no-autonomous-send.test.ts; Frontend/lib/help-content.ts (alet).",
  },
  {
    key: "two-step-verification-control",
    kind: "CLAIM",
    topic: "security-controls",
    displayRank: 10,
    title: "Two-step verification",
    summary: "Accounts can be protected with an authenticator app.",
    body: {
      paragraphs: ["Accounts can use an authenticator app as a second step at sign-in, with recovery codes for when the app is not available."],
      background: ["A second step means that a stolen password is not enough on its own to open an account."],
    },
    evidence: "Backend/src/modules/auth/mfa.service.ts; Backend/tests/mfa.test.ts. Whether it is mandatory depends on a setting, so that is not claimed.",
  },
];

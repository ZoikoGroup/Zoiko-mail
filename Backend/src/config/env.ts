import { z } from "zod";
import "dotenv/config";

// docker-compose passes unset optional vars through as empty strings (`${VAR:-}`),
// and an empty string is present-but-invalid rather than absent. Treat it as absent
// so an unconfigured mail provider does not fail validation.
const blankAsUndefined = (value: unknown) => (value === "" ? undefined : value);

/** Boolean env var parsed from the literal strings "true" / "false". */
const boolFlag = (fallback: "true" | "false") =>
  z.enum(["true", "false"]).default(fallback).transform((value: "true" | "false") => value === "true");

/**
 * Exported so the validation rules can be tested directly.
 *
 * `env` below is parsed once at import time from the real process
 * environment, which makes the rules themselves — the TLS guard in
 * particular — untestable without spawning a process per case.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  JSON_BODY_LIMIT: z.string().regex(/^\d+(kb|mb)$/i).default("1mb"),
  COMPRESSION_THRESHOLD: z.coerce.number().int().min(0).default(1024),
  HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  HTTP_HEADERS_TIMEOUT_MS: z.coerce.number().int().positive().default(35_000),
  HTTP_KEEP_ALIVE_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default("12h"),
  // Minutes, not hours: a step-up proves freshness, and a long-lived one
  // would just be a second access token (Security §5).
  STEP_UP_EXPIRES_IN: z.string().default("5m"),
  JWT_REFRESH_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default("7d"),
  // The session lifetime when "Remember me for 30 days" is ticked at sign-in.
  // Unticked sign-ins keep JWT_REFRESH_EXPIRES_IN. The sign-in page promises
  // 30 days, so change the two together.
  JWT_REFRESH_REMEMBER_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default("30d"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  // Both spellings of the local frontend: the browser treats localhost and
  // 127.0.0.1 as different origins, and a page opened at the one the API did
  // not allow failed every request as "Unable to reach Zoiko Mail".
  CORS_ORIGIN: z.string().default("http://localhost:3000,http://127.0.0.1:3000"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
  REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  REFRESH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  INVITATION_EXPIRES_IN_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  ATTACHMENT_STORAGE_PATH: z.string().min(1).default("storage/attachments"),
  ATTACHMENT_MAX_SIZE_BYTES: z.coerce.number().int().positive().max(25 * 1024 * 1024).default(10 * 1024 * 1024),
  MAIL_SEND_WINDOW_MS: z.coerce.number().int().min(60_000).default(3_600_000),
  MAIL_MAX_RECIPIENTS_PER_WINDOW: z.coerce.number().int().positive().default(100),
  MAIL_SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(15_000),
  MAIL_SCHEDULE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  /** How often the snooze wake-up sweep runs. A snoozed message can sit up
   * to this long past its wake time before reappearing in Inbox. */
  SNOOZE_WAKE_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
  /** How often due task reminders are sent; a reminder can arrive up to this late. */
  TASK_REMINDER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
  JOB_WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(10_000),
  // Compliance housekeeping: flags deletions past their 30-day SLA and
  // drops expired idempotency records. Minutes rather than seconds, since
  // both are measured in hours and days.
  COMPLIANCE_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(900_000),
  EXPORT_STORAGE_PATH: z.string().min(1).default("storage/exports"),
  OPERATIONS_KEY: z.string().min(32).default("change-me-operations-key-min-32-chars"),
  OTP_CODE_LENGTH: z.coerce.number().int().min(4).max(10).default(6),
  OTP_TTL_MS: z.coerce.number().int().min(60_000).default(600_000),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_RESEND_COOLDOWN_MS: z.coerce.number().int().min(10_000).default(60_000),
  OTP_RESEND_MAX_PER_HOUR: z.coerce.number().int().min(1).max(20).default(5),
  /**
   * Invitation lookup and claim. Higher than the password-reset ceiling on
   * purpose: the lookup runs on page load, and a company onboarding six
   * people behind one office NAT would trip a limit of five before anybody
   * had done anything wrong. The token is 32 random bytes, so this is depth
   * rather than the thing standing between an attacker and a workspace.
   */
  INVITATION_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  PASSWORD_RESET_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  PASSWORD_RESET_TTL_MS: z.coerce.number().int().min(60_000).default(900_000), // 15 min
  SYSTEM_MAIL_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  SYSTEM_MAIL_FROM: z.string().email().default("no-reply@zoikomail.com"),
  PROVIDER_CALLBACK_SECRET: z.string().min(32).default("change-me-provider-callback-secret-32"),
  PROVIDER_EVENT_WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(10_000),
  PROVIDER_EVENT_RETRY_BASE_MS: z.coerce.number().int().min(1_000).default(30_000),
  /**
   * Comma-separated rollout flags — QA §7 names "feature flag available" as a
   * Feature-QA entry criterion. Read through config/featureFlags.ts rather
   * than here, so the set stays enumerable; a flag gates rollout, never
   * authorisation, which is the capability matrix's job.
   */
  FEATURE_FLAGS: z.string().default(""),
  // ── Service API (ZoikoDomains ↔ Zoiko Mail integration) ───────────────────
  // Off by default. With it off, POST /api/v1/service/* returns 404 and no
  // existing behaviour changes. Turn on only once a ServiceClient is seeded.
  SERVICE_API_ENABLED: boolFlag("false"),
  /** Lifetime of a minted service access token. Short: the client re-mints. */
  SERVICE_API_TOKEN_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default("10m"),
  /**
   * Signing key for service tokens, kept separate from the user-session key so
   * a problem with one can never affect the other. Optional: when unset,
   * service tokens fall back to JWT_ACCESS_SECRET, so leaving it out changes
   * nothing. Set it (to a value different from JWT_ACCESS_SECRET) to isolate
   * the two before enabling the service API in production.
   */
  SERVICE_API_JWT_SECRET: z.preprocess(blankAsUndefined, z.string().min(32).optional()),
  MAIL_PROVIDER_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  IMAP_HOST: z.string().min(1).default("imap.secureserver.net"),
  IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
  IMAP_SECURE: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  SMTP_HOST: z.string().min(1).default("smtpout.secureserver.net"),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_SECURE: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  MAIL_PROVIDER_USERNAME: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  MAIL_PROVIDER_PASSWORD: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  MAIL_PROVIDER_FROM_ADDRESS: z.preprocess(blankAsUndefined, z.string().email().optional()),
  MAIL_PROVIDER_TENANT_ID: z.preprocess(blankAsUndefined, z.string().uuid().optional()),
  MAIL_PROVIDER_MEMBERSHIP_ID: z.preprocess(blankAsUndefined, z.string().uuid().optional()),
  MAIL_PROVIDER_SYNC_INTERVAL_MS: z.coerce.number().int().min(60_000).default(300_000),
  MAIL_PROVIDER_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
  // ── Hosted mailboxes (Stalwart) ──────────────────────────────────────────
  // The mail server that holds the real accounts behind "Create email".
  // Off by default: with it off, provisioning refuses rather than creating a
  // database-only mailbox and calling it hosted.
  STALWART_ENABLED: boolFlag("false"),
  /** Origin of the Stalwart server, e.g. https://mail.zoikomail.com. Not the admin UI path. */
  STALWART_BASE_URL: z.preprocess(blankAsUndefined, z.string().url().optional()),
  /**
   * Secret-store reference holding the Stalwart API key (sent as a Bearer
   * token). A reference rather than the key itself, so the value lives where
   * DKIM keys and connector tokens live and never in the process environment.
   */
  STALWART_API_TOKEN_REF: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).default("stalwart-api-token"),
  STALWART_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  /**
   * Register a verified workspace domain in Stalwart the first time a mailbox
   * is created on it. Off means the domain must already exist in Stalwart,
   * and provisioning fails with STALWART_DOMAIN_MISSING until it does.
   */
  STALWART_AUTO_CREATE_DOMAINS: boolFlag("true"),
  /**
   * The Stalwart role new accounts get. Unset: the built-in User role, which
   * on v0.16.25 carries 244 permissions — and Stalwart only lets a key assign
   * a role whose every permission the key holds. Set to the id of a custom
   * role (an `x:Role` object) to give mailboxes just what they need, so the
   * platform key needs fewer permissions too.
   */
  STALWART_ACCOUNT_ROLE_ID: z.preprocess(blankAsUndefined, z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional()),
  /**
   * Decision D1 (implementation guide v2.5 §12): set to false to make Zoiko
   * itself the mailbox store. Create Email then creates the Zoiko mailbox and
   * its owner's invitation and never an account on the mail server, whether
   * or not one is connected. Mail for such a mailbox lives in Zoiko's
   * database; it is never described as hosted on the mail server.
   *
   * Left unset (true), creation works as before: an account on the mail
   * server, and a refusal when none is configured.
   */
  STALWART_ACCOUNT_PROVISIONING: boolFlag("true"),

  // ── Outbound relay (decision D2) ──────────────────────────────────────────
  // An authenticated SMTP relay that sends mail from any mailbox on a
  // sending-enabled domain, as that mailbox's own address: Amazon SES
  // (email-smtp.<region>.amazonaws.com:587), Brevo (smtp-relay.brevo.com:587)
  // or any provider with SMTP submission. Off until configured; with it off,
  // mail to outside addresses fails honestly as EXTERNAL_DELIVERY_NOT_CONFIGURED.
  RELAY_ENABLED: boolFlag("false"),
  RELAY_SMTP_HOST: z.preprocess(blankAsUndefined, z.string().optional()),
  RELAY_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  /** true for implicit TLS (465); false upgrades with STARTTLS (587), which is then required. */
  RELAY_SMTP_SECURE: boolFlag("false"),
  RELAY_SMTP_USERNAME: z.preprocess(blankAsUndefined, z.string().optional()),
  RELAY_SMTP_PASSWORD: z.preprocess(blankAsUndefined, z.string().optional()),
  RELAY_SMTP_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),

  // ── Inbound ingest ────────────────────────────────────────────────────────
  // POST /api/v1/internal/inbound/messages takes a raw message from the
  // inbound edge (the Cloudflare Email Worker in the pilot, Stalwart later)
  // signed with this shared secret. Unset, the endpoint refuses everything.
  INBOUND_WEBHOOK_SECRET: z.preprocess(blankAsUndefined, z.string().min(32).optional()),
  /** Largest raw message accepted, in bytes (Cloudflare Email Routing's own cap is 25 MiB). */
  INBOUND_MAX_MESSAGE_BYTES: z.coerce.number().int().min(1_024).default(26_214_400),
  /** How old a signed request may be before it is refused as a replay. */
  INBOUND_SIGNATURE_TOLERANCE_MS: z.coerce.number().int().min(10_000).default(300_000),
  /**
   * Allow the cleanup worker to destroy accounts on Stalwart, and allow an
   * admin to delete a hosted mailbox at all.
   *
   * Off by default and meant to stay off until the staging checks in
   * docs/DEPLOYMENT.md are done: whether the management key may count another
   * account's mail, and what destroying an account does to its stored mail,
   * are not verified. With it off, deleting a hosted mailbox is refused
   * (nothing is deleted and no orphan is left), and cleanup tasks that erasure
   * has queued wait rather than run.
   */
  STALWART_DELETE_ENABLED: boolFlag("false"),
  // ── Azure Communication Services Email (relay domain automation) ─────────
  /** Prepare Azure automatically when a domain or mailbox is added. Off by default. */
  AZURE_ACS_ENABLED: boolFlag("false"),
  AZURE_TENANT_ID: z.preprocess(blankAsUndefined, z.string().uuid().optional()),
  /** The management identity (`zoiko-acs-admin`) — never the SMTP sending identity. */
  AZURE_CLIENT_ID: z.preprocess(blankAsUndefined, z.string().uuid().optional()),
  /** Secret-store reference holding that identity's client secret. */
  AZURE_CLIENT_SECRET_REF: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).default("azure-acs-client-secret"),
  AZURE_SUBSCRIPTION_ID: z.preprocess(blankAsUndefined, z.string().uuid().optional()),
  AZURE_RESOURCE_GROUP: z.preprocess(blankAsUndefined, z.string().regex(/^[\w.()-]{1,90}$/).optional()),
  AZURE_EMAIL_SERVICE: z.preprocess(blankAsUndefined, z.string().regex(/^[\w-]{1,63}$/).optional()),
  AZURE_COMM_SERVICE: z.preprocess(blankAsUndefined, z.string().regex(/^[\w-]{1,63}$/).optional()),
  AZURE_ACS_API_VERSION: z.string().regex(/^\d{4}-\d{2}-\d{2}(-preview)?$/).default("2023-04-01"),
  AZURE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(20_000),
  MAIL_CLEANUP_INTERVAL_MS: z.coerce.number().int().min(1_000).default(30_000),
  /** How long a worker may hold a cleanup task before another may take it over. */
  MAIL_CLEANUP_LEASE_MS: z.coerce.number().int().min(10_000).default(300_000),
  /** Completed cleanup tasks are kept this long as evidence, then purged. */
  MAIL_CLEANUP_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
  // Floor is 4 so the test suite can hash cheaply; anything below 10 is rejected
  // outside NODE_ENV=test by the refinement below. Without this the suite could
  // not boot at all, because tests/setup.ts sets 4 for speed.
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  // Secret access — Security §15. "env" reads SECRET_<REF> for local and CI use;
  // "gcp" routes through Secret Manager and fails loudly until it is wired.
  SECRET_STORE: z.enum(["env", "gcp"]).default("env"),
  SECRET_CACHE_TTL_MS: z.coerce.number().int().min(0).max(3_600_000).default(300_000),
  // Where the env/file-backed writable store persists secrets for local dev
  // (JSON/real Secret Manager is used in production). Must be a local dir that
  // is gitignored; connector OAuth tokens are written here.
  SECRET_FILE_DIR: z.string().min(1).default(".secrets"),
  // GCP Secret Manager project id. When absent the SDK falls back to ADC /
  // GOOGLE_CLOUD_PROJECT; set it explicitly for multi-account environments.
  SECRET_MANAGER_PROJECT: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  // Google OAuth 2.0 client ID and allowed hosted domain for login.
  GOOGLE_CLIENT_ID: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  GOOGLE_ALLOWED_HD: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  FLAG_GOOGLE_LOGIN_ENABLED: boolFlag("false"),
  GOOGLE_CLIENT_SECRET: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  GOOGLE_REDIRECT_URI: z.preprocess(blankAsUndefined, z.string().url().optional()),
  // The client ID the browser's Sign In with Google button is initialized
  // with (NEXT_PUBLIC_GOOGLE_CLIENT_ID). It can differ from GOOGLE_CLIENT_ID:
  // the ID-token leg only needs the public client ID, while the Gmail
  // connector needs the secret + redirect URI. ID tokens issued for this
  // audience are accepted on /auth/google alongside GOOGLE_CLIENT_ID.
  GOOGLE_SIGNIN_CLIENT_ID: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  // Encryption key for token-at-rest (64 hex chars = 32 bytes for AES-256-GCM)
  ENCRYPTION_KEY: z.preprocess(blankAsUndefined, z.string().length(64).optional()),
  // Stripe — used for subscription & billing (TEST mode). All three are optional:
  // checkout/portal/webhook fail closed until configured.
  STRIPE_SECRET_KEY: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  STRIPE_WEBHOOK_SECRET: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  STRIPE_PUBLISHABLE_KEY: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  FLAG_CONNECTOR_GMAIL_ENABLED: boolFlag("true"),
  FLAG_CONNECTOR_M365_ENABLED: boolFlag("true"),
  // Gmail connector — users.watch Pub/Sub push topic + catch-up sync cadence.
  // GMAIL_PUBSUB_TOPIC is optional: without it watch is skipped and sync runs
  // on the catch-up interval only.
  GMAIL_PUBSUB_TOPIC: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  GMAIL_SYNC_INTERVAL_MS: z.coerce.number().int().min(60_000).default(300_000),
  GMAIL_HISTORY_PAGE_SIZE: z.coerce.number().int().min(1).max(500).default(100),
  // Microsoft 365 connector — MSAL confidential client + Graph change
  // notifications. All optional until the app is provisioned.
  MICROSOFT_CLIENT_ID: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  MICROSOFT_CLIENT_SECRET: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  MICROSOFT_TENANT_ID: z.string().min(1).default("common"),
  MICROSOFT_REDIRECT_URI: z.preprocess(blankAsUndefined, z.string().url().optional()),
  MICROSOFT_SYNC_INTERVAL_MS: z.coerce.number().int().min(60_000).default(300_000),
  // Public HTTPS URL receiving Graph change notifications + lifecycle events.
  MICROSOFT_NOTIFICATION_URL: z.preprocess(blankAsUndefined, z.string().url().optional()),
  MICROSOFT_NOTIFICATION_CLIENT_STATE: z.string().min(8).default("zoiko-connector-beta"),
  // "Continue with Microsoft" sign-in. A separate app registration from the
  // connector above, on purpose: sign-in runs in the browser (an Entra
  // "Single-page application" registration, PKCE, no secret), while the
  // connector is a confidential server client. The browser is configured with
  // the same id as NEXT_PUBLIC_MICROSOFT_CLIENT_ID; ID tokens for any other
  // audience are refused.
  FLAG_MICROSOFT_LOGIN_ENABLED: boolFlag("false"),
  MICROSOFT_SIGNIN_CLIENT_ID: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  // Optional: comma-separated Entra tenant ids allowed to sign in. Unset
  // admits any work, school or personal Microsoft account (subject to the
  // verified-email rule in microsoft.verifier.ts).
  MICROSOFT_SIGNIN_ALLOWED_TENANTS: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  FLAG_AI_EXTRACTION_ENABLED: boolFlag("true"),
  FLAG_AI_DRAFTING_ENABLED: boolFlag("true"),
  // AI extraction pipeline (ZM-BE-007/008/009): provider is configurable.
  // "mock" runs deterministic heuristics with no external calls (tests + local
  // dev); "openai" requires OPENAI_API_KEY.
  AI_PROVIDER: z.enum(["mock", "openai"]).default("mock"),
  OPENAI_API_KEY: z.preprocess(blankAsUndefined, z.string().min(1).optional()),
  OPENAI_MODEL: z.string().min(1).default("gpt-4o-mini"),
  // OpenAI SDK timeout for a single request and retry budget for transient
  // failures (429 rate limits, 5xx, connection errors). The SDK backs off
  // automatically; exhausted retries surface as a retryable job failure.
  OPENAI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  OPENAI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  // AI assistant (Alet): questions one person may send per minute, and the
  // longest answer it may write. Both bound what one account can spend.
  ASSISTANT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(20),
  ASSISTANT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(4000).default(1200),
  // Files attached to assistant questions: where images are kept, and how big
  // any one file may be (OpenAI accepts images up to 20 MB).
  ASSISTANT_STORAGE_PATH: z.string().default("storage/assistant"),
  ASSISTANT_ATTACHMENT_MAX_BYTES: z.coerce.number().int().positive().max(20 * 1024 * 1024).default(10 * 1024 * 1024),
  // ── Custom-domain DNS ────────────────────────────────────────────────────
  // The platform's own mail infrastructure. Every record a customer domain is
  // asked to publish is derived from these, so they must name hosts that
  // exist: the MX hosts must accept mail for customer domains, and the SPF
  // include must itself publish an SPF record listing the sending IPs.
  /** `host:priority` pairs, comma-separated. */
  DNS_MX_HOSTS: z.string()
    .regex(/^[a-z0-9.-]+:\d{1,5}(,[a-z0-9.-]+:\d{1,5})*$/i, "use host:priority[,host:priority]")
    .default("mail.zoikomail.com:10"),
  DNS_SPF_INCLUDE: z.string().regex(/^[a-z0-9._-]+$/i).default("_spf.zoikomail.com"),
  /**
   * Comma-separated extra SPF includes for the same record, e.g.
   * `spf.protection.outlook.com` when Azure Communication Services is the relay
   * (Azure's SPF proof needs it, and a domain may publish only one SPF record).
   */
  DNS_SPF_EXTRA_INCLUDES: z.string().regex(/^([a-z0-9._-]+(,[a-z0-9._-]+)*)?$/i, "comma-separated hostnames").default(""),
  /** How the generated SPF record ends. ~all is the safe default while a domain migrates. */
  DNS_SPF_ALL: z.enum(["~all", "-all"]).default("~all"),
  DNS_DKIM_SELECTOR_PREFIX: z.string().regex(/^[a-z][a-z0-9]{0,15}$/).default("zm"),
  DNS_DKIM_KEY_BITS: z.coerce.number().int().refine((bits) => bits === 1024 || bits === 2048, "1024 or 2048").default(2048),
  /** How long a replaced DKIM key's record stays published for mail in flight. */
  DNS_DKIM_RETIRE_GRACE_MS: z.coerce.number().int().min(0).default(7 * 24 * 3_600_000),
  /** Default DMARC aggregate-report mailbox, when a domain does not set its own. */
  DNS_DMARC_RUA: z.preprocess(blankAsUndefined, z.string().email().optional()),
  /** Mail-client autoconfiguration target. Unset means no autodiscover records. */
  DNS_AUTOCONFIG_HOST: z.preprocess(blankAsUndefined, z.string().regex(/^[a-z0-9.-]+$/i).optional()),
  DNS_RECORD_TTL: z.coerce.number().int().min(300).max(86_400).default(3600),
  /** Comma-separated resolver IPs. Unset uses the system resolver. */
  DNS_RESOLVER_SERVERS: z.preprocess(blankAsUndefined, z.string().optional()),
  DNS_RESOLVER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  /** How often the synchronizer looks for domains that are due a check. */
  DNS_SYNC_INTERVAL_MS: z.coerce.number().int().min(1_000).default(30_000),
  DNS_SYNC_BATCH_SIZE: z.coerce.number().int().min(1).max(200).default(20),
  /** Re-check cadence once a domain is healthy. */
  DNS_RECHECK_VERIFIED_MS: z.coerce.number().int().min(60_000).default(6 * 3_600_000),
  /** Ownership must appear within this window, or the domain is marked FAILED. */
  DNS_VERIFICATION_WINDOW_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(72),
  /** Consecutive definitive failures before a sending domain is suspended. */
  DNS_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
  /** Time an owner gets to publish records after the expected set changes. */
  DNS_CHANGE_GRACE_HOURS: z.coerce.number().int().min(0).max(24 * 30).default(72),
  /** Minimum gap between two admin-triggered checks of one domain. */
  DNS_MANUAL_CHECK_COOLDOWN_MS: z.coerce.number().int().min(0).default(5_000),
  DNS_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
   FLAG_MFA_ENFORCEMENT_ENABLED: boolFlag("true"),
  FLAG_HOSTED_MAIL_PILOT_ENABLED: boolFlag("false"),
  FLAG_OUTBOUND_SENDING_ENABLED: boolFlag("true"),
  FLAG_CUSTOM_DOMAIN_ENABLED: boolFlag("false"),
  FLAG_PROVIDER_CALLBACKS_ACCEPTING: boolFlag("true"),
  // ── Public Alet, the anonymous visitor chatbot ───────────────────────────
  // Off by default. Not in common/flags: that list is for capabilities scoped
  // to a tenant, and this one has no tenant. Staff can also stop the chatbot
  // without a restart, from the support console.
  PUBLIC_ALET_ENABLED: boolFlag("false"),
  /** One setting, because the public name still needs legal clearance. */
  PUBLIC_ALET_NAME: z.string().trim().min(1).max(40).default("Alet™"),
  PUBLIC_ALET_SUPPORT_EMAIL: z.string().email().default("support@zoikomail.com"),
  /** Unset, the chatbot says no sales contact is published. */
  PUBLIC_ALET_SALES_EMAIL: z.preprocess(blankAsUndefined, z.string().email().optional()),
  /** Where privacy requests go. Unset, they go to the support address. */
  PUBLIC_ALET_PRIVACY_EMAIL: z.preprocess(blankAsUndefined, z.string().email().optional()),
  /** An official status page, once there is one. */
  PUBLIC_ALET_STATUS_URL: z.preprocess(blankAsUndefined, z.string().url().startsWith("https://").optional()),
  /** Unset, the chatbot says prices are not published yet. */
  /** Daily totals of which parts of the chat are used. Left out: on for development, off in production until Privacy approves. */
  PUBLIC_ALET_USAGE_COUNTS: z.preprocess(blankAsUndefined, z.enum(["true", "false"]).transform((v) => v === "true").optional()),
  /** The day the privacy notice in PUBLIC_ALET_NOTICE_VERSION took effect, such as 2027-01-31. */
  PUBLIC_ALET_NOTICE_DATE: z.preprocess(blankAsUndefined, z.string().date().optional()),
  /** Official pages the chat may link to. Each is left out until it is set. */
  PUBLIC_ALET_PRODUCT_URL: z.preprocess(blankAsUndefined, z.string().url().startsWith("https://").optional()),
  PUBLIC_ALET_CONTACT_URL: z.preprocess(blankAsUndefined, z.string().url().startsWith("https://").optional()),
  PUBLIC_ALET_ABUSE_URL: z.preprocess(blankAsUndefined, z.string().url().startsWith("https://").optional()),
  PUBLIC_ALET_PRICING_URL: z.preprocess(blankAsUndefined, z.string().url().startsWith("https://").optional()),
  /**
   * How long a guest session lasts. No default: the period is a privacy
   * decision, and until it is made no session is created.
   */
  PUBLIC_ALET_SESSION_MINUTES: z.preprocess(blankAsUndefined, z.coerce.number().int().min(5).max(1440).optional()),
  PUBLIC_ALET_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  PUBLIC_ALET_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  /** Sentences read aloud. A long guide has about thirty. */
  PUBLIC_ALET_SPEECH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  PUBLIC_ALET_SUBMIT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  /** Forms that are on, once each has a team to answer it: support, security, sales, privacy. */
  PUBLIC_ALET_FORMS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((f) => f.trim().toUpperCase()).filter(Boolean))
    .pipe(z.array(z.enum(["SUPPORT", "SECURITY", "SALES", "PRIVACY"]))),
  /** Ratings and reports about what the chatbot said. */
  PUBLIC_ALET_FEEDBACK_ENABLED: boolFlag("false"),
  /** Offers product updates, as its own unticked choice, on the sales form. */
  PUBLIC_ALET_MARKETING_OPT_IN: boolFlag("false"),
  /** Which privacy notice visitors are agreeing under. No default. */
  PUBLIC_ALET_NOTICE_VERSION: z.preprocess(blankAsUndefined, z.string().max(60).optional()),
  /** Days a finished request is kept. No default: a privacy decision. */
  PUBLIC_ALET_RECORD_DAYS: z.preprocess(blankAsUndefined, z.coerce.number().int().min(1).max(3650).optional()),
  /** AI answers, written by Groq and nobody else. Needs GROQ_API_KEY. */
  PUBLIC_ALET_AI_ENABLED: boolFlag("false"),
  /** Used by the public chatbot only. */
  GROQ_API_KEY: z.preprocess(blankAsUndefined, z.string().trim().optional()),
  /** Must support strict structured output, or no answer can be read. */
  GROQ_MODEL: z.preprocess(blankAsUndefined, z.string().trim().default("openai/gpt-oss-120b")),
  /** Tried in this order while GROQ_MODEL is over its limit: Groq counts each model by itself. */
  GROQ_SPARE_MODEL: z.preprocess(blankAsUndefined, z.string().trim().default("qwen/qwen3.8-27b,openai/gpt-oss-20b")),
  /**
   * Replies written from the AI's own knowledge, without a published source.
   * No page uses this, and it is never available in production.
   */
  PUBLIC_ALET_WRITING_HELP: boolFlag("false"),
  /**
   * Speaking a question and hearing the answer. Left out, it is on for
   * development and off in production, until its privacy wording is approved.
   */
  PUBLIC_ALET_VOICE_ENABLED: z.preprocess(blankAsUndefined, z.enum(["true", "false"]).transform((v) => v === "true").optional()),
  /** Most questions sent to the AI in a day, for every visitor together. */
  PUBLIC_ALET_AI_DAILY_LIMIT: z.coerce.number().int().min(0).default(500),
  PUBLIC_ALET_AI_SESSION_LIMIT: z.coerce.number().int().min(1).default(20),
  /** Most questions from one address in a day, so nobody uses up everyone's. */
  PUBLIC_ALET_AI_ADDRESS_LIMIT: z.coerce.number().int().min(1).default(60),
  /** Most requests and reports saved in a day, against floods of spam. */
  PUBLIC_ALET_SUBMIT_DAILY_LIMIT: z.coerce.number().int().min(1).default(300),
}).superRefine((value, context) => {
  if (value.JWT_ACCESS_SECRET === value.JWT_REFRESH_SECRET) {
    context.addIssue({ code: "custom", path: ["JWT_REFRESH_SECRET"], message: "must differ from JWT_ACCESS_SECRET" });
  }
  // The point of a separate service key is isolation; reusing the access key
  // defeats it. Only checked when one is actually set.
  if (value.SERVICE_API_JWT_SECRET && value.SERVICE_API_JWT_SECRET === value.JWT_ACCESS_SECRET) {
    context.addIssue({ code: "custom", path: ["SERVICE_API_JWT_SECRET"], message: "must differ from JWT_ACCESS_SECRET" });
  }
  // Caught at start-up, rather than by a visitor whose request is refused.
  const aletNeeds: Record<string, boolean> = {
    PUBLIC_ALET_SESSION_MINUTES: value.PUBLIC_ALET_FORMS.length > 0 || value.PUBLIC_ALET_FEEDBACK_ENABLED || value.PUBLIC_ALET_AI_ENABLED,
    PUBLIC_ALET_NOTICE_VERSION: value.PUBLIC_ALET_FORMS.length > 0 || value.PUBLIC_ALET_FEEDBACK_ENABLED || value.PUBLIC_ALET_AI_ENABLED,
    PUBLIC_ALET_RECORD_DAYS: value.PUBLIC_ALET_FORMS.length > 0 || value.PUBLIC_ALET_FEEDBACK_ENABLED,
    ENCRYPTION_KEY: value.PUBLIC_ALET_FORMS.length > 0 || value.PUBLIC_ALET_FEEDBACK_ENABLED,
    GROQ_API_KEY: value.PUBLIC_ALET_AI_ENABLED,
    PUBLIC_ALET_SALES_EMAIL: value.PUBLIC_ALET_FORMS.includes("SALES"),
  };
  for (const [key, needed] of Object.entries(aletNeeds)) {
    if (needed && value[key as keyof typeof value] === undefined) {
      context.addIssue({ code: "custom", path: [key], message: "is required by the public chatbot features that are switched on" });
    }
  }
  if (value.NODE_ENV !== "test" && value.BCRYPT_ROUNDS < 10) {
    context.addIssue({
      code: "custom",
      path: ["BCRYPT_ROUNDS"],
      message: "must be at least 10 outside the test environment",
    });
  }
  if (value.NODE_ENV === "production") {
    for (const key of ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "OPERATIONS_KEY", "PROVIDER_CALLBACK_SECRET"] as const) {
      if (/change-me|example|development|test-secret/i.test(value[key])) {
        context.addIssue({ code: "custom", path: [key], message: "must be a production secret" });
      }
    }
  }
  if (value.MAIL_PROVIDER_ENABLED) {
    for (const key of ["MAIL_PROVIDER_USERNAME", "MAIL_PROVIDER_PASSWORD", "MAIL_PROVIDER_FROM_ADDRESS", "MAIL_PROVIDER_TENANT_ID", "MAIL_PROVIDER_MEMBERSHIP_ID"] as const) {
      if (!value[key]) {
        context.addIssue({ code: "custom", path: [key], message: "is required when MAIL_PROVIDER_ENABLED=true" });
      }
    }
    // TLS is required per protocol, and the exemption is per protocol too.
    //
    // Security §16 requires TLS for provider traffic and Infrastructure §8
    // sets TLS 1.2 as the floor, but a local mail container has no
    // certificate, so a plaintext loopback hop has to be allowed for
    // development. The narrow form matters: the previous version was
    //
    //     SMTP_HOST !== "localhost" && IMAP_HOST !== "localhost" && (...)
    //
    // which skips the check for *both* protocols as soon as *either* host is
    // localhost. A developer pointing SMTP at a local container while IMAP
    // still reached a real server would have had IMAP_SECURE=false accepted
    // in silence. Each protocol now answers for itself.
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (!value.IMAP_SECURE && !loopbackHosts.has(value.IMAP_HOST)) {
      context.addIssue({
        code: "custom",
        path: ["IMAP_SECURE"],
        message: `IMAP TLS must remain enabled for ${value.IMAP_HOST}`,
      });
    }
    if (!value.SMTP_SECURE && !loopbackHosts.has(value.SMTP_HOST)) {
      context.addIssue({
        code: "custom",
        path: ["SMTP_SECURE"],
        message: `SMTP TLS must remain enabled for ${value.SMTP_HOST}`,
      });
    }
  }
  if (value.RELAY_ENABLED) {
    for (const key of ["RELAY_SMTP_HOST", "RELAY_SMTP_USERNAME", "RELAY_SMTP_PASSWORD"] as const) {
      if (!value[key]) context.addIssue({ code: "custom", path: [key], message: "is required when RELAY_ENABLED=true" });
    }
  }
  if (value.AZURE_ACS_ENABLED) {
    for (const key of ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_SUBSCRIPTION_ID", "AZURE_RESOURCE_GROUP", "AZURE_EMAIL_SERVICE", "AZURE_COMM_SERVICE"] as const) {
      if (!value[key]) context.addIssue({ code: "custom", path: [key], message: "is required when AZURE_ACS_ENABLED=true" });
    }
  }
  if (value.STALWART_ENABLED) {
    if (!value.STALWART_BASE_URL) {
      context.addIssue({ code: "custom", path: ["STALWART_BASE_URL"], message: "is required when STALWART_ENABLED=true" });
    } else {
      // The API key travels on every request, so plaintext is only tolerated
      // on loopback, where a local Stalwart container has no certificate.
      const url = new URL(value.STALWART_BASE_URL);
      const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
      if (url.protocol !== "https:" && !loopback) {
        context.addIssue({ code: "custom", path: ["STALWART_BASE_URL"], message: "must use https outside loopback" });
      }
    }
  }
  if (value.FLAG_GOOGLE_LOGIN_ENABLED && !value.GOOGLE_CLIENT_ID) {
    context.addIssue({
      code: "custom",
      path: ["GOOGLE_CLIENT_ID"],
      message: "is required when FLAG_GOOGLE_LOGIN_ENABLED=true",
    });
  }
  if (value.FLAG_MICROSOFT_LOGIN_ENABLED && !value.MICROSOFT_SIGNIN_CLIENT_ID) {
    context.addIssue({
      code: "custom",
      path: ["MICROSOFT_SIGNIN_CLIENT_ID"],
      message: "is required when FLAG_MICROSOFT_LOGIN_ENABLED=true",
    });
  }

  // One client id serves two different Google features, and they need
  // different things:
  //
  //   Connecting a Gmail mailbox is an authorization-code flow, so it needs
  //   the secret and a registered redirect URI as well.
  //   Signing in verifies an ID token against Google's keys, which needs
  //   nothing but the client id.
  //
  // So a half-configured connector is still an error, but requiring the
  // secret merely because a client id exists would break sign-in, which is
  // legitimately configured with the id alone. The trio is demanded only
  // once something connector-specific has been set.
  const connectorVars = [value.GOOGLE_CLIENT_SECRET, value.GOOGLE_REDIRECT_URI] as const;
  if (connectorVars.some(Boolean) && !(value.GOOGLE_CLIENT_ID && connectorVars.every(Boolean))) {
    context.addIssue({
      code: "custom",
      path: ["GOOGLE_CLIENT_SECRET"],
      message: "GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI configure the Gmail connector and require GOOGLE_CLIENT_ID too; sign-in alone needs only GOOGLE_CLIENT_ID",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }

  return parsed.data;
}

export const env = loadEnv();
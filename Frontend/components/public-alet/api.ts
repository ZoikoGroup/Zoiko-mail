import { API_BASE } from "@/lib/config";

/**
 * The public chatbot's own API client.
 *
 * It must never use lib/api-client: that one attaches the signed-in person's
 * token, and the chatbot is anonymous even on a page where somebody is signed
 * in. No cookies, no token, no referrer.
 */
const BASE = `${API_BASE}/public/alet`;
const TIMEOUT_MS = 10_000;

export type AletErrorKind = "OFFLINE" | "RATE_LIMITED" | "OUTAGE" | "SOURCE_REVOKED" | "UNVERIFIED" | "SENSITIVE" | "INVALID" | "SESSION" | "LIMIT" | "CHANGED" | "CLOSED" | "AI_DOWN" | "SLOW" | "SUBJECT" | "SUBMIT_LIMIT" | "PLANS_CHANGED" | "REFUSED" | "LOST";
export interface AletErrorInfo {
  /** Seconds the server asked us to wait. */
  retryAfter?: number;
  /** Lets support find what happened. */
  requestId?: string;
  replacement?: { key: string; title: string };
  /** Names of the details that were not accepted. */
  fields?: string[];
}

export class AletError extends Error {
  constructor(readonly kind: AletErrorKind, readonly info: AletErrorInfo = {}) {
    super(kind);
  }
}

export interface AletLink {
  key: string;
  label: string;
  url: string;
}
export interface AletConfig {
  enabled: boolean;
  /** Whether this server uses guest sessions. */
  sessions: boolean;
  name: string;
  /** Whether questions can be answered by AI, as well as searched. */
  aiAnswers: boolean;
  /** Whether the chat inside the mail app also writes emails. */
  writingHelp?: boolean;
  feedback: boolean;
  reportReasons: Array<{ id: string; label: string }>;
  reportVersion: string | null;
  noticeVersion: string | null;
  /** Help topics, for narrowing results. */
  topics: Array<{ id: string; label: string }>;
  /** Screens staff have not stopped. */
  screens: string[];
  /** Only the forms that have a team to answer them. */
  forms: RequestFormInfo[];
  defaultLocale: string;
  locales: Array<{ tag: string; label: string; direction: string }>;
  links: Record<"signIn" | "support" | "sales" | "pricing" | "help" | "privacy" | "accessibility" | "privacyContact" | "terms" | "statusPage", AletLink | null>;
}
export interface Topic {
  id: string;
  label: string;
  description: string;
  guideCount: number;
}
export interface GuideSummary {
  key: string;
  topic: string;
  title: string;
  summary: string;
  version: number;
}
export interface Article {
  key: string;
  topic: string;
  version: number;
  title: string;
  summary: string;
  paragraphs: string[];
  background: string[];
  steps: string[];
  warning: string | null;
  appliesTo?: string | null;
  standing?: "CONFIRMED" | "RESTRICTED" | "NOT_APPLICABLE";
  /** The feature this describes is off in this service. */
  setupOff?: boolean;
  /** A published incident may be the reason for this problem. */
  incident?: boolean;
  links: AletLink[];
  publishedAt: string | null;
  reviewedAt: string | null;
}
export interface ClaimTopic {
  id: string;
  label: string;
  status: "PUBLISHED" | "UNVERIFIED" | "WITHDRAWN";
  claims: Article[];
}
export interface OnboardingRoute {
  id: string;
  title: string;
  description: string;
  guideKey: string | null;
  action: AletLink | null;
}
export type FieldId = "email" | "name" | "organization" | "teamSize" | "message";
export interface RequestFormInfo {
  kind: string;
  title: string;
  intro: string;
  categories: Array<{ id: string; label: string }>;
  fields: Array<{ id: FieldId; required: boolean }>;
  consent: string;
  marketing: string | null;
  recipient: string;
}
export type RequestInput = { kind: string; category: string; email: string } & Record<Exclude<FieldId, "email">, string | null> & { about?: string[] };
export interface Preview {
  input: RequestInput;
  recipient: string;
  consent: string;
  noticeVersion?: string;
  /** Names of the plans the request mentions. */
  about?: string[];
  reviewToken: string;
}
export type Subject = { type: "guide"; key: string; version: number } | { type: "answer"; ref: string };
export interface Excerpt {
  question: string;
  answer: string;
}
export type AnswerRoute = "security" | "plans" | "status" | "contact" | "privacy" | "account" | "trust" | "moving" | "start";
export type Answer =
  | { type: "ROUTE"; route: AnswerRoute }
  | { type: "CLARIFY" | "UNVERIFIED"; guides: GuideSummary[]; incident?: boolean; /** The first guide does answer it. */ near?: boolean }
  /** Written for the reader inside the mail app, not taken from the guides. */
  | { type: "HELP"; text: string }
  | {
      type: "ANSWER";
      sentences: Array<{ text: string; source: number; /** Background, not about Zoiko Mail. */ general?: boolean; /** Which numbered step of its guide. */ step?: number | null }>;
      sources: Array<GuideSummary & { number: number; kind: "GUIDE" | "CLAIM"; appliesTo?: string | null; setupOff?: boolean; publishedAt: string | null; reviewedAt: string | null }>;
      incident?: boolean;
      ref: string;
    };
export interface GuideRoute {
  id: string;
  title: string;
  description: string;
  guideKey: string | null;
  incident?: boolean;
}
export interface ProviderSupport {
  provider: string;
  label?: string;
  state: "AVAILABLE" | "LIMITED" | "NOT_SUPPORTED" | "NOT_VERIFIED";
  caveats: string[];
  reviewedAt: string | null;
  key?: string | null;
  version?: number | null;
}
export interface ProblemList {
  routes: GuideRoute[];
  providers?: ProviderSupport[];
  phishingGuideKey?: string | null;
}
export interface Plan {
  key: string;
  title: string;
  summary: string;
  version: number;
  publishedAt: string | null;
  reviewedAt: string | null;
  market: string;
  currency: string;
  interval: "MONTH" | "YEAR";
  unit: "USER" | "MAILBOX" | "ORGANIZATION";
  amount: string | null;
  taxNote: string | null;
  terms?: string[];
  effectiveAt: string;
  features: Array<{ name: string; state: "INCLUDED" | "CONDITIONAL" | "EXCLUDED" | "UNAVAILABLE"; note: string | null }>;
}
export type ComponentState = "OPERATIONAL" | "DEGRADED" | "PARTIAL_OUTAGE" | "MAJOR_OUTAGE" | "MAINTENANCE" | "UNKNOWN";
export type NoticeState = "INVESTIGATING" | "IDENTIFIED" | "MONITORING" | "RESOLVED" | "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
export interface Notice {
  key: string;
  type: "incident" | "maintenance";
  title: string;
  state: NoticeState;
  finished: boolean;
  overdue?: boolean;
  region?: string | null;
  version?: number;
  components: string[];
  startsAt: string;
  endsAt: string | null;
  estimatedAt: string | null;
  validUntil?: string | null;
  updates: Array<{ version: number; state: NoticeState; text: string; publishedAt: string }>;
}
export interface ServiceStatus {
  verified: boolean;
  /** There was a confirmation, and it has run out. */
  stale?: boolean;
  confirmedAt: string | null;
  validUntil: string | null;
  components: Array<{ id: string; label: string; state: ComponentState }>;
  notices: Notice[];
}
export interface Moving {
  providers: Array<{ id: string; label: string }>;
  goals: Array<
    GuideRoute & {
      support: ProviderSupport[];
    }
  >;
}
export interface SearchPage {
  results: GuideSummary[];
  hasMore: boolean;
  /** The words after putting a likely typing mistake right. */
  corrected?: string | null;
  incident?: boolean;
  route?: AnswerRoute | null;
}

/** Made here and sent again with every retry, so nothing is done twice. */
export function newKey(): string {
  // crypto.randomUUID is missing on pages that are not served over https.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function kindOf(status: number, reason?: string): AletErrorKind {
  if (status === 429) return reason === "QUESTION_LIMIT" ? "LIMIT" : reason === "SUBMIT_LIMIT" ? "SUBMIT_LIMIT" : "RATE_LIMITED";
  if (status === 503 && reason === "AI_UNAVAILABLE") return "AI_DOWN";
  // Refused for certain, so there is nothing to look for afterwards.
  if (status === 503 && reason === "NOT_ACCEPTED") return "REFUSED";
  if (status === 401) return "SESSION";
  if (status === 409) return reason === "REVIEW_CHANGED" ? "CHANGED" : reason === "FORM_UNAVAILABLE" ? "CLOSED" : reason === "PLANS_CHANGED" ? "PLANS_CHANGED" : "INVALID";
  if (status === 410) return "SOURCE_REVOKED";
  if (status === 404) return reason === "SUBJECT_UNKNOWN" ? "SUBJECT" : "UNVERIFIED";
  if (status === 400 || status === 413) return reason === "SENSITIVE_INPUT" ? "SENSITIVE" : "INVALID";
  return "OUTAGE";
}

async function call<T>(
  path: string,
  signal?: AbortSignal,
  body?: object,
  { method = body ? "POST" : "GET", session, key, timeout: wait = TIMEOUT_MS }: { method?: string; session?: string; key?: string; timeout?: number } = {}
): Promise<T> {
  const timeout = new AbortController();
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    timeout.abort();
  }, wait);
  const stop = () => timeout.abort();
  signal?.addEventListener("abort", stop);
  try {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(session ? { "X-Alet-Session": session } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        signal: timeout.signal,
      });
    } catch {
      // The browser's own flag is only a hint about which words to use.
      throw new AletError(navigator.onLine === false ? "OFFLINE" : wait > TIMEOUT_MS ? (slow ? "SLOW" : "LOST") : "OUTAGE");
    }
    const json = (await res.json().catch(() => null)) as
      | { data?: T; requestId?: string; error?: { details?: Array<{ path?: string }> & { reason?: string; retryAfterSeconds?: number; replacement?: { key: string; title: string } } } }
      | null;
    if (!res.ok) {
      const details = json?.error?.details;
      throw new AletError(kindOf(res.status, details?.reason), { retryAfter: details?.retryAfterSeconds, requestId: json?.requestId, replacement: details?.replacement,
        fields: Array.isArray(details) ? details.flatMap((d) => (d.path ? [d.path] : [])) : undefined });
    }
    if (!json || json.data === undefined) throw new AletError("OUTAGE");
    return json.data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export const aletApi = {
  config: (signal?: AbortSignal) => call<AletConfig>("/config", signal),
  startSession: (locale: string) => call<{ token: string; expiresAt: string }>("/sessions", undefined, { locale }),
  endSession: (session: string) => call<unknown>("/sessions/current", undefined, undefined, { method: "DELETE", session }),
  topics: (signal?: AbortSignal) => call<{ topics: Topic[] }>("/help/topics", signal),
  topicGuides: (id: string, signal?: AbortSignal) =>
    call<{ guides: GuideSummary[] }>(`/help/topics/${encodeURIComponent(id)}`, signal),
  search: (query: string, page: number, topic?: string, signal?: AbortSignal) =>
    call<SearchPage>("/help/search", signal, { query, page, ...(topic ? { topic } : {}) }),
  /** Which of these key@version pairs may still be shown. */
  current: (refs: string[], signal?: AbortSignal) => call<{ current: string[] }>("/help/current", signal, { refs: refs.slice(0, 200) }),
  article: (key: string, signal?: AbortSignal) => call<Article>(`/help/articles/${encodeURIComponent(key)}`, signal),
  claims: (signal?: AbortSignal) => call<{ topics: ClaimTopic[] }>("/claims", signal),
  problems: (signal?: AbortSignal) => call<ProblemList>("/problems", signal),
  plans: (signal?: AbortSignal) => call<{ revision: string; plans: Plan[] }>("/plans", signal),
  status: (signal?: AbortSignal) => call<ServiceStatus>("/status", signal),
  moving: (signal?: AbortSignal) => call<Moving>("/moving", signal),
  answer: (session: string, key: string, question: string, guide?: { key: string; version: number }, earlier?: string, signal?: AbortSignal, helper?: { draft?: string }) =>
    call<Answer>("/answers", signal, { question, ...(helper ? { helper: true, ...helper } : {}), ...(guide ? { guide } : {}), ...(earlier ? { earlier } : {}) }, { session, key, timeout: 45_000 }),
  preview: (session: string, input: RequestInput) => call<Preview>("/requests/preview", undefined, input, { session }),
  submit: (session: string, key: string, body: { request: RequestInput; reviewToken: string; consent: true; marketingOptIn: boolean; leaveEmpty: string }) =>
    call<{ reference: string }>("/requests", undefined, body, { session, key }),
  report: (session: string, key: string, body: { subject: Subject; category: string; note: string | null; excerpt: Excerpt | null; reportVersion: string }) =>
    call<{ reference: string }>("/reports", undefined, body, { session, key }),
  outcome: (session: string, key: string) =>
    call<{ saved: boolean; receipt: { reference: string } | null }>(`/requests/by-key/${key}`, undefined, undefined, { session }),
  rate: (session: string, subject: Subject, helpful: boolean) => call<unknown>("/ratings", undefined, { subject, helpful }, { session }),
  /** Whether a named address may still be opened, and where it goes now. */
  link: (key: string) => call<AletLink>(`/links/${encodeURIComponent(key)}`),
  onboarding: (signal?: AbortSignal) => call<{ routes: OnboardingRoute[] }>("/capabilities", signal),
};

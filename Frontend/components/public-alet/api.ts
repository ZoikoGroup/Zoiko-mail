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

export type AletErrorKind = "OFFLINE" | "RATE_LIMITED" | "OUTAGE" | "SOURCE_REVOKED" | "UNVERIFIED" | "SENSITIVE" | "INVALID";

export class AletError extends Error {
  constructor(readonly kind: AletErrorKind) {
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
  name: string;
  defaultLocale: string;
  locales: Array<{ tag: string; label: string; direction: string }>;
  links: Record<"support" | "sales" | "pricing" | "help" | "privacy" | "accessibility", AletLink | null>;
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
  links: AletLink[];
  publishedAt: string | null;
  reviewedAt: string | null;
}
export interface ClaimTopic {
  id: string;
  label: string;
  status: "PUBLISHED" | "UNVERIFIED";
  claims: Article[];
}
export interface OnboardingRoute {
  id: string;
  title: string;
  description: string;
  guideKey: string | null;
  action: AletLink | null;
}
export interface SearchPage {
  results: GuideSummary[];
  hasMore: boolean;
}

function kindOf(status: number, reason?: string): AletErrorKind {
  if (status === 429) return "RATE_LIMITED";
  if (status === 410) return "SOURCE_REVOKED";
  if (status === 404) return "UNVERIFIED";
  if (status === 400 || status === 413) return reason === "SENSITIVE_INPUT" ? "SENSITIVE" : "INVALID";
  return "OUTAGE";
}

async function call<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  const stop = () => timeout.abort();
  signal?.addEventListener("abort", stop);
  try {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        signal: timeout.signal,
      });
    } catch {
      // The browser's own flag is only a hint about which words to use.
      throw new AletError(navigator.onLine === false ? "OFFLINE" : "OUTAGE");
    }
    const json = (await res.json().catch(() => null)) as
      | { data?: T; error?: { details?: { reason?: string } } }
      | null;
    if (!res.ok) throw new AletError(kindOf(res.status, json?.error?.details?.reason));
    if (!json || json.data === undefined) throw new AletError("OUTAGE");
    return json.data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export const aletApi = {
  config: (signal?: AbortSignal) => call<AletConfig>("/config", signal),
  topics: (signal?: AbortSignal) => call<{ topics: Topic[] }>("/help/topics", signal),
  topicGuides: (id: string, signal?: AbortSignal) =>
    call<{ guides: GuideSummary[] }>(`/help/topics/${encodeURIComponent(id)}`, signal),
  search: (query: string, page: number, signal?: AbortSignal) => call<SearchPage>("/help/search", signal, { query, page }),
  article: (key: string, signal?: AbortSignal) => call<Article>(`/help/articles/${encodeURIComponent(key)}`, signal),
  claims: (signal?: AbortSignal) => call<{ topics: ClaimTopic[] }>("/claims", signal),
  onboarding: (signal?: AbortSignal) => call<{ routes: OnboardingRoute[] }>("/capabilities", signal),
};

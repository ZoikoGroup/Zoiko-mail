import { apiRequest } from "./api-client";
import { getAccessToken, getPlatformToken } from "./auth-storage";

/** What the public chatbot may say, for the Zoiko staff console. */
export type AletStatus = "DRAFT" | "REVIEW" | "APPROVED" | "PUBLISHED" | "SUPERSEDED" | "WITHDRAWN";
export type AletKind = "GUIDE" | "CLAIM" | "PLAN" | "CAPABILITY" | "NOTICE" | "HEALTH";
export type AletSubmissionStatus = "NEW" | "IN_PROGRESS" | "CLOSED";
export type AletResult = "FIXED" | "ANSWERED" | "NO_CHANGE" | "DUPLICATE" | "INVALID";
export interface AletSubmission {
  id: string;
  reference: string;
  kind: "SUPPORT" | "SECURITY" | "SALES" | "PRIVACY" | "REPORT";
  category: string;
  status: AletSubmissionStatus;
  priority: number;
  restricted: boolean;
  contentRefs: string[];
  createdAt: string;
  outcome: string | null;
  result: AletResult | null;
}
export interface AletInbox {
  items: AletSubmission[];
  hasMore: boolean;
  /** Restricted items this person may not open. */
  hidden: number;
  ratings: Array<{ ref: string; helpful: number; notHelpful: number }>;
}

export interface AletBody {
  paragraphs: string[];
  background: string[];
  steps: string[];
  warning: string | null;
  linkKeys: string[];
  aliases: string[];
  /** For trust statements: what they are limited to, and how they stand. */
  appliesTo?: string | null;
  standing?: "CONFIRMED" | "RESTRICTED" | "NOT_APPLICABLE";
}
export interface AletWording {
  title: string;
  summary: string;
  /** Fixed fields for a record; an AletBody for a guide or trust statement. */
  body: AletBody | Record<string, unknown>;
  evidence: string;
  /** Who keeps this true. Needed before it can be reviewed. */
  owner: string | null;
  /** The feature it depends on. */
  requires: string | null;
  expiresAt: string | null;
}
export interface AletVersion extends AletWording {
  id: string;
  contentId: string;
  version: number;
  status: AletStatus;
  createdByUserId: string | null;
  submittedByUserId: string | null;
  approvedByUserId: string | null;
  publishedAt: string | null;
  withdrawalReason: string | null;
  replacementKey: string | null;
  updatedAt: string;
  content: { key: string; kind: AletKind; topic: string; displayRank: number };
}
export interface AletOverview {
  enabledInSettings: boolean;
  versions: AletVersion[];
  switches: Array<{ key: string; disabled: boolean; reason: string; updatedAt: string }>;
  audits: Array<{ id: string; eventType: string; contentKey: string | null; version: number | null; reason: string | null; actor: string | null; createdAt: string }>;
  capabilities: string[];
  topics: Record<AletKind, Array<{ id: string; label: string }>>;
  linkKeys: string[];
  providers: Array<{ id: string; label: string }>;
  components: Array<{ id: string; label: string }>;
  features: string[];
  readiness: Array<{ label: string; ok: boolean; detail: string }>;
  /** Daily totals added up over 30 days. Nothing about any visitor. */
  usage: { on: boolean; totals: Array<{ event: string; total: number }> };
}

function staff<T>(path: string, method: "GET" | "POST" | "PUT" = "GET", body?: object): Promise<T> {
  return apiRequest<T>(`/support/platform/public-alet${path}`, {
    method,
    body,
    accessToken: getPlatformToken() ?? getAccessToken(),
  });
}

export const aletStaffApi = {
  overview: () => staff<AletOverview>("/"),
  create: (input: AletWording & { key: string; kind: AletKind; topic: string }) => staff<AletVersion>("/content", "POST", input),
  edit: (id: string, input: AletWording) => staff<AletVersion>(`/versions/${id}`, "PUT", input),
  revise: (id: string, input: AletWording) => staff<AletVersion>(`/versions/${id}/revise`, "POST", input),
  act: (id: string, action: "submit" | "approve" | "publish") => staff<AletVersion>(`/versions/${id}/${action}`, "POST"),
  sendBack: (id: string, reason: string) => staff<AletVersion>(`/versions/${id}/send-back`, "POST", { reason }),
  withdraw: (id: string, reason: string, replacementKey: string | null) =>
    staff<AletVersion>(`/versions/${id}/withdraw`, "POST", { reason, replacementKey }),
  inbox: (status: AletSubmissionStatus | undefined, page: number) =>
    staff<AletInbox>(`/submissions?page=${page}${status ? `&status=${status}` : ""}`),
  deleteSubmission: (id: string, reason: string) => staff(`/submissions/${id}/delete`, "POST", { reason }),
  openSubmission: (id: string) =>
    staff<AletSubmission & { details: Record<string, unknown>; marketingOptIn: boolean; noticeVersion: string }>(`/submissions/${id}`),
  moveSubmission: (id: string, status: AletSubmissionStatus, outcome?: string, result?: AletResult) => staff(`/submissions/${id}`, "PUT", { status, outcome, result }),
  setSwitch: (key: string, disabled: boolean, reason: string) => staff("/switches", "PUT", { key, disabled, reason }),
};

import { apiRequest } from "./api-client";
import { getAccessToken, getPlatformToken } from "./auth-storage";

/** What the public chatbot may say, for the Zoiko staff console. */
export type AletStatus = "DRAFT" | "REVIEW" | "APPROVED" | "PUBLISHED" | "SUPERSEDED" | "WITHDRAWN";
export type AletKind = "GUIDE" | "CLAIM";

export interface AletBody {
  paragraphs: string[];
  background: string[];
  steps: string[];
  warning: string | null;
  linkKeys: string[];
  aliases: string[];
}
export interface AletWording {
  title: string;
  summary: string;
  body: AletBody;
  evidence: string;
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
  updatedAt: string;
  content: { key: string; kind: AletKind; topic: string; displayRank: number };
}
export interface AletOverview {
  enabledInSettings: boolean;
  versions: AletVersion[];
  switches: Array<{ key: string; disabled: boolean; reason: string; updatedAt: string }>;
  audits: Array<{ id: string; eventType: string; contentKey: string | null; version: number | null; reason: string | null; createdAt: string }>;
  topics: Record<AletKind, Array<{ id: string; label: string }>>;
  linkKeys: string[];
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
  actWithReason: (id: string, action: "send-back" | "withdraw", reason: string) =>
    staff<AletVersion>(`/versions/${id}/${action}`, "POST", { reason }),
  setSwitch: (key: string, disabled: boolean, reason: string) => staff("/switches", "PUT", { key, disabled, reason }),
};

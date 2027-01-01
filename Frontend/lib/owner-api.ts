import { apiDownload, apiRequest } from "./api-client";
import type { DnsRecord } from "./domains-api";
import type { RemediationAction } from "./account-security-api";
import {
  mailboxDisplayStatus,
  type InvitationStatus,
  type MailboxStatusRow,
  type ProvisioningStatus,
} from "./mailbox-provisioning-api";

// ─── Membership / Users ───────────────────────────────────────────────────────

export interface Member {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  role: "OWNER" | "ADMIN" | "MEMBER" | "SUPPORT";
  status: "ACTIVE" | "INVITED" | "SUSPENDED";
  joinedAt: string;
  lastActiveAt: string | null;
}

export interface Invitation {
  id: string;
  email: string;
  role: "ADMIN" | "MEMBER" | "SUPPORT";
  status: "PENDING" | "ACCEPTED" | "EXPIRED";
  createdAt: string;
  expiresAt: string;
  /** Only when email is off: the link to pass on. A credential; show it once, never store it. */
  invitationLink?: string | null;
}

export async function getMembers(): Promise<Member[]> {
  const res = await apiRequest<{ members: Array<{
    id: string; tenantId: string; userId: string;
    role: Member["role"]; status: Member["status"];
    createdAt: string; updatedAt: string;
    user: { id: string; email: string; displayName: string; status: string };
  }> }>("/membership/members");
  return res.members.map((m) => ({
    id: m.id,
    userId: m.userId,
    displayName: m.user.displayName,
    email: m.user.email,
    role: m.role,
    status: m.status,
    joinedAt: m.createdAt,
    lastActiveAt: null,
  }));
}

export interface InviteMemberInput {
  email: string;
  role: "ADMIN" | "MEMBER" | "SUPPORT";
}

export async function inviteMember(input: InviteMemberInput): Promise<Invitation> {
  return apiRequest<Invitation>("/membership/invitations", {
    method: "POST",
    body: input,
  });
}

export async function cancelInvitation(membershipId: string): Promise<void> {
  await apiRequest(`/membership/invitations/${membershipId}`, { method: "DELETE" });
}

export interface InvitationLookup {
  email: string;
  tenantName: string;
  role: string;
  /**
   * True when the invited address has no real account yet — the placeholder
   * `createInvitation` made carries a random password nobody knows, so this
   * person has to choose one before they can sign in at all.
   *
   * False means the address already belongs to somebody. They sign in first
   * and accept from their own session; an invitation must never be a way to
   * set a password on an account that already exists.
   */
  needsPassword: boolean;
  /**
   * The link was already used to join. Opening it again is a sign-in, not a
   * failure. Optional because older APIs do not send it.
   */
  alreadyAccepted?: boolean;
}

/** What this link is for, asked before anyone has a session. */
export async function lookupInvitation(token: string): Promise<InvitationLookup> {
  // In the body, not the query string: URLs end up in proxy access logs.
  // No session either way — the token is the credential, and a stale session
  // left in this browser by somebody else must not turn a 401 into a sign-out.
  return apiRequest("/membership/invitations/lookup", { method: "POST", body: { token }, auth: false });
}

/** Choose a password and join. No session is issued; the next step is signing in. */
export async function claimInvitation(
  invitationToken: string,
  password: string
): Promise<{ email: string }> {
  return apiRequest("/membership/invitations/claim", {
    method: "POST",
    body: { invitationToken, password },
    auth: false,
  });
}

export async function acceptInvitation(invitationToken: string): Promise<{ id: string; role: string; status: string }> {
  return apiRequest("/membership/invitations/accept", {
    method: "POST",
    body: { invitationToken },
  });
}

export async function acceptInvitationById(membershipId: string): Promise<{ id: string; role: string; status: string }> {
  return apiRequest("/membership/invitations/accept", {
    method: "POST",
    body: { membershipId },
  });
}

export interface UpdateMemberInput {
  role?: "ADMIN" | "MEMBER" | "SUPPORT";
  status?: "ACTIVE" | "SUSPENDED";
}

export async function updateMember(membershipId: string, input: UpdateMemberInput): Promise<Member> {
  return apiRequest<Member>(`/membership/members/${membershipId}`, {
    method: "PATCH",
    body: input,
  });
}

export async function removeMember(membershipId: string): Promise<void> {
  await apiRequest(`/membership/members/${membershipId}`, { method: "DELETE" });
}

// ─── Domains ──────────────────────────────────────────────────────────────────

export interface Domain {
  id: string;
  domain: string;
  verificationStatus: "PENDING" | "VERIFIED" | "FAILED";
  mxStatus: "PENDING" | "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
  spfStatus: "PENDING" | "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
  dkimStatus: "PENDING" | "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
  dmarcStatus: "PENDING" | "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
  isActive: boolean;
  verificationToken: string;
  lastCheckedAt: string | null;
  errorDetails: Record<string, { code: string; message: string }>;
  createdAt: string;
  /** The records to publish, generated by the server for this domain. */
  records: DnsRecord[];
}

type DnsStatus = "PENDING" | "VERIFIED" | "FAILED" | "NOT_CONFIGURED";
const mapDns = (s: string): DnsStatus =>
  s === "VALID" ? "VERIFIED" : s === "INVALID" ? "FAILED" : s === "NOT_CONFIGURED" ? "NOT_CONFIGURED" : "PENDING";

interface DomainDto {
  id: string; domainName: string; verificationStatus: string;
  mxStatus: string; spfStatus: string; dkimStatus: string; dmarcStatus: string;
  sendingEnabled: boolean; verificationToken?: string;
  lastCheckedAt: string | null; errorDetails?: Record<string, { code: string; message: string }> | null;
  createdAt: string;
  records?: DnsRecord[];
}

const mapDomain = (d: DomainDto): Domain => ({
  id: d.id,
  domain: d.domainName,
  verificationStatus: d.verificationStatus as Domain["verificationStatus"],
  mxStatus: mapDns(d.mxStatus),
  spfStatus: mapDns(d.spfStatus),
  dkimStatus: mapDns(d.dkimStatus),
  dmarcStatus: mapDns(d.dmarcStatus),
  isActive: d.sendingEnabled,
  verificationToken: d.verificationToken ?? "",
  lastCheckedAt: d.lastCheckedAt,
  errorDetails: d.errorDetails ?? {},
  createdAt: d.createdAt,
  records: d.records ?? [],
});

export async function getDomains(): Promise<Domain[]> {
  const res = await apiRequest<{ domains: DomainDto[] }>("/domains/");
  return res.domains.map(mapDomain);
}

export interface AddDomainInput {
  domain: string;
}

export async function addDomain(input: AddDomainInput): Promise<Domain> {
  const res = await apiRequest<DomainDto>("/domains/", {
    method: "POST",
    body: { domainName: input.domain },
  });
  return mapDomain(res);
}

/** A diagnostics run returns the domain with every record's fresh verdict. */
export type DomainDiagnosticsResult = Domain;

export async function runDiagnostics(domainId: string): Promise<DomainDiagnosticsResult> {
  return mapDomain(await apiRequest<DomainDto>(`/domains/${domainId}/diagnostics`, { method: "POST" }));
}

export interface DomainCheck {
  id: string;
  verificationStatus: string;
  mxStatus: string;
  spfStatus: string;
  dkimStatus: string;
  dmarcStatus: string;
  errorDetails: Record<string, { code: string; message: string }> | null;
  checkedAt: string;
}

export async function getDomainChecks(domainId: string): Promise<DomainCheck[]> {
  const res = await apiRequest<{ checks: DomainCheck[] }>(`/domains/${domainId}/checks`);
  return res.checks;
}

export async function activateDomain(domainId: string): Promise<Domain> {
  const res = await apiRequest<DomainDto>(`/domains/${domainId}/activate`, { method: "POST" });
  return mapDomain(res);
}

export async function deleteDomain(domainId: string): Promise<{ id: string; domainName: string }> {
  return apiRequest<{ id: string; domainName: string }>(`/domains/${domainId}`, { method: "DELETE" });
}

// ─── Audit ────────────────────────────────────────────────────────────────────

export interface AuditEvent {
  id: string;
  actorId: string;
  actorName: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  targetName: string;
  ipAddress: string;
  status: "SUCCESS" | "FAILURE";
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditEventQuery {
  page?: number;
  limit?: number;
  eventType?: string;
  eventTypePrefix?: string[];
  actorType?: "USER" | "ADMIN" | "SUPPORT" | "SYSTEM" | "PROVIDER" | "AI_WORKER";
  actorId?: string;
  targetType?: string;
  targetId?: string;
  from?: string;
  to?: string;
}

/**
 * The audit log has no status column; a failed attempt is told by the event
 * carrying a failure in its type (`LOGIN_FAILED`, `MFA_CHALLENGE_FAILED`,
 * …) or in the metadata the service attached. Reporting `SUCCESS` always
 * would dress up refusals as approvals, so derive it from those two signals.
 */
function deriveAuditStatus(eventType: string, metadata: Record<string, unknown>): "SUCCESS" | "FAILURE" {
  if (/_FAILED$/.test(eventType) || /_(FAILED|DENIED|REJECTED|BLOCKED)$/.test(eventType)) return "FAILURE";
  const metaResult = metadata?.result;
  const metaStatus = metadata?.status;
  if (typeof metaResult === "string" && metaResult.toUpperCase() === "FAILURE") return "FAILURE";
  if (typeof metaStatus === "string" && metaStatus.toUpperCase() === "FAILURE") return "FAILURE";
  return "SUCCESS";
}

export async function getAuditEvents(query: AuditEventQuery = {}): Promise<{ events: AuditEvent[]; total: number; page: number; limit: number }> {
  const params = new URLSearchParams();
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  if (query.eventType) params.set("eventType", query.eventType);
  if (query.actorType) params.set("actorType", query.actorType);
  if (query.actorId) params.set("actorUserId", query.actorId);
  if (query.targetType) params.set("targetType", query.targetType);
  if (query.targetId) params.set("targetId", query.targetId);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  query.eventTypePrefix?.forEach((prefix) => params.append("eventTypePrefix", prefix));
  const res = await apiRequest<{
    events: Array<{
      id: string; actorUserId: string; eventType: string; targetType: string;
      targetId: string; ipAddress: string | null; metadata: Record<string, unknown>;
      createdAt: string;
      actor: { id: string; email: string; displayName: string } | null;
    }>;
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>(`/audit/events?${params.toString()}`);
  return {
    events: res.events.map((e) => ({
      id: e.id,
      actorId: e.actorUserId,
      actorName: e.actor?.displayName ?? "System",
      actorEmail: e.actor?.email ?? "",
      action: e.eventType,
      targetType: e.targetType,
      targetId: e.targetId,
      targetName: String(e.metadata?.targetName ?? e.targetId),
      ipAddress: e.ipAddress ?? "",
      status: deriveAuditStatus(e.eventType, e.metadata),
      metadata: e.metadata,
      createdAt: e.createdAt,
    })),
    total: res.pagination.total,
    page: res.pagination.page,
    limit: res.pagination.limit,
  };
}

// ─── Policies ─────────────────────────────────────────────────────────────────

export interface Policy {
  id: string;
  name: string;
  description: string;
  category: "AI_FEATURES" | "SENDING" | "RETENTION" | "DELETION" | "ABUSE";
  isEnabled: boolean;
  config: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Backend PolicyType → frontend category */
const TYPE_TO_CATEGORY: Record<string, Policy["category"]> = {
  AI: "AI_FEATURES",
  SENDING: "SENDING",
  RETENTION: "RETENTION",
  DELETION: "DELETION",
  ABUSE: "ABUSE",
};

/** Frontend category → backend PolicyType */
const CATEGORY_TO_TYPE: Record<Policy["category"], string> = {
  AI_FEATURES: "AI",
  SENDING: "SENDING",
  RETENTION: "RETENTION",
  DELETION: "DELETION",
  ABUSE: "ABUSE",
};

export async function getPolicies(): Promise<Policy[]> {
  const res = await apiRequest<{ policies: Array<{
    id: string; name: string; description: string | null;
    type: string; status: string; rules: Record<string, unknown>;
    createdByUserId: string; createdAt: string; updatedAt: string;
  }> }>("/policies/");
  return res.policies.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description ?? "",
    category: TYPE_TO_CATEGORY[p.type] ?? "AI_FEATURES",
    isEnabled: p.status === "ACTIVE",
    config: p.rules,
    createdBy: p.createdByUserId,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));
}

export interface CreatePolicyInput {
  name: string;
  description: string;
  category: Policy["category"];
  config: Record<string, unknown>;
}

export async function createPolicy(input: CreatePolicyInput): Promise<Policy> {
  return apiRequest<Policy>("/policies/", {
    method: "POST",
    body: {
      type: CATEGORY_TO_TYPE[input.category],
      name: input.name,
      description: input.description,
      rules: input.config,
    },
  });
}

export async function activatePolicy(policyId: string): Promise<Policy> {
  return apiRequest<Policy>(`/policies/${policyId}/activate`, { method: "POST" });
}

export async function deactivatePolicy(policyId: string): Promise<Policy> {
  return apiRequest<Policy>(`/policies/${policyId}/deactivate`, { method: "POST" });
}

// ─── Tenant ───────────────────────────────────────────────────────────────────

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  planCode: string;
  timezone?: string | null;
  language?: string | null;
  createdAt: string;
}

export async function getCurrentTenant(): Promise<Tenant> {
  return apiRequest<Tenant>("/tenants/current");
}

export interface UpdateTenantInput {
  name?: string;
  timezone?: string;
  language?: string;
}

export async function updateTenant(input: UpdateTenantInput): Promise<Tenant> {
  return apiRequest<Tenant>("/tenants/current", {
    method: "PATCH",
    body: input,
  });
}

export interface GeneralWorkspaceSettings {
  emailNotifications: boolean;
  digestFrequency: "daily" | "weekly" | "none";
  theme: "light" | "dark" | "system";
  /** Senders see when colleagues first read their messages. */
  readReceipts: boolean;
  timezone: string;
  language: string;
}

export type UpdateGeneralSettingsInput = Partial<
  Pick<GeneralWorkspaceSettings, "emailNotifications" | "digestFrequency" | "theme" | "readReceipts">
>;

export async function getGeneralSettings(): Promise<GeneralWorkspaceSettings> {
  return apiRequest<GeneralWorkspaceSettings>("/tenants/settings/general");
}

export async function updateGeneralSettings(
  input: UpdateGeneralSettingsInput
): Promise<Tenant> {
  return apiRequest<Tenant>("/tenants/settings/general", {
    method: "PATCH",
    body: input,
  });
}

// ─── Suppressions ─────────────────────────────────────────────────────────────

export interface SuppressionEntry {
  id: string;
  emailHash: string;
  reason: "HARD_BOUNCE" | "COMPLAINT" | "ADMIN";
  sourceEventId: string | null;
  active: boolean;
  createdAt: string;
}

export async function getSuppressions(): Promise<SuppressionEntry[]> {
  const res = await apiRequest<{ entries: SuppressionEntry[] }>(
    "/delivery-protection/suppressions"
  );
  return res.entries;
}

export async function addSuppression(email: string): Promise<SuppressionEntry> {
  return apiRequest<SuppressionEntry>("/delivery-protection/suppressions", {
    method: "POST",
    body: { email },
  });
}

export async function deactivateSuppression(suppressionId: string): Promise<SuppressionEntry> {
  return apiRequest<SuppressionEntry>(
    `/delivery-protection/suppressions/${suppressionId}`,
    { method: "DELETE" }
  );
}

// ─── Delivery Events ──────────────────────────────────────────────────────────

export type DeliveryEventType =
  | "ACCEPTED" | "QUEUED" | "DELIVERED" | "DEFERRED" | "FAILED" | "BOUNCED"
  | "COMPLAINED" | "REJECTED" | "BLOCKED" | "SUPPRESSED" | "RATE_LIMITED"
  | "PROVIDER_ERROR";

export interface DeliveryEventRow {
  id: string;
  type: DeliveryEventType;
  failureCode: string | null;
  failureReason: string | null;
  providerEventId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  messageId: string | null;
  subject: string | null;
  fromAddress: string | null;
  recipients: { email: string; type: string; deliveryStatus: string }[];
}

export async function getDeliveryEvents(
  params: { type?: DeliveryEventType; limit?: number } = {}
): Promise<DeliveryEventRow[]> {
  const search = new URLSearchParams();
  if (params.type) search.set("type", params.type);
  if (params.limit) search.set("limit", String(params.limit));
  const qs = search.toString();
  const res = await apiRequest<{ events: DeliveryEventRow[] }>(
    `/mail/admin/delivery-events${qs ? `?${qs}` : ""}`
  );
  return res.events;
}

// ─── Provider Events ──────────────────────────────────────────────────────────

export type ProviderEventStatus = "RECEIVED" | "RETRY" | "PROCESSED" | "FAILED" | "DEAD_LETTER";
export type ConnectorProvider = "GMAIL" | "MICROSOFT_365" | "IMAP_SMTP";

export interface ProviderEventRow {
  id: string;
  providerEventId: string | null;
  provider: ConnectorProvider;
  accountEmail: string;
  accountStatus: string;
  eventType: string;
  processingStatus: ProviderEventStatus;
  errorCode: string | null;
  attempts: number;
  maxAttempts: number;
  receivedAt: string;
  processedAt: string | null;
}

export async function getProviderEvents(
  params: { status?: ProviderEventStatus; provider?: ConnectorProvider; limit?: number } = {}
): Promise<ProviderEventRow[]> {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.provider) search.set("provider", params.provider);
  if (params.limit) search.set("limit", String(params.limit));
  const qs = search.toString();
  const res = await apiRequest<{ events: ProviderEventRow[] }>(
    `/connectors/provider-events${qs ? `?${qs}` : ""}`
  );
  return res.events;
}

export async function replayDeadLetter(eventId: string): Promise<void> {
  await apiRequest(`/connectors/dead-letter/${eventId}/replay`, { method: "POST" });
}

// ─── Onboarding ─────────────────────────────────────────────────────────────

export interface OnboardingSteps {
  workspaceCreated: boolean;
  domainAdded: boolean;
  domainVerified: boolean;
  mailboxCreated: boolean;
  providerConnected: boolean;
  teamInvited: boolean;
}

export interface OnboardingStatus {
  steps: OnboardingSteps;
  completedCount: number;
  totalSteps: number;
  isComplete: boolean;
}

export async function getOnboardingStatus(): Promise<OnboardingStatus> {
  return apiRequest<OnboardingStatus>("/tenants/onboarding-status");
}

// ─── Usage ───────────────────────────────────────────────────────────────

export interface UsageStorage {
  used: number;
  limit: number;
  attachmentsBytes: number;
  mailboxes: Array<{ address: string; used: number; limit: number }>;
}

export interface UsageEmails {
  sent: number;
  received: number;
  failed: number;
  draft: number;
  scheduled: number;
}

export interface UsageDelivery {
  delivered: number;
  bounced: number;
  failed: number;
  rejected: number;
  blocked: number;
  complained: number;
  deferred: number;
  rateLimited: number;
  providerErrors: number;
  successRate: number | null;
}

export interface UsageConnectedAccounts {
  total: number;
  active: number;
  providers: Record<string, number>;
}

export interface UsageData {
  period: { days: number; since: string };
  planCode: string;
  storage: UsageStorage;
  mailboxes: { count: number };
  emails: UsageEmails;
  emailVolume: Array<{ date: string; count: number }>;
  emailVolumeByStatus: Array<{ date: string; sent: number; received: number; failed: number }>;
  apiUsage: Array<{ date: string; count: number }>;
  delivery: UsageDelivery;
  topMailboxes: Array<{ address: string; messageCount: number }>;
  activeMembers: number;
  totalDomains: number;
  connectedAccounts: UsageConnectedAccounts;
}

export async function getUsage(days: number = 30): Promise<UsageData> {
  return apiRequest<UsageData>(`/tenants/usage?days=${days}`);
}

// ─── Connectors ───────────────────────────────────────────────────────────────

export interface Connector {
  id: string;
  provider: "GMAIL" | "MICROSOFT_365";
  email: string;
  displayName: string;
  status: "ACTIVE" | "DISCONNECTED" | "ERROR";
  syncStatus: "IDLE" | "SYNCING" | "FAILED";
  lastSyncAt: string | null;
  connectedAt: string;
}

export async function getConnectors(): Promise<Connector[]> {
  const res = await apiRequest<{ accounts: Array<{
    id: string; provider: string; email: string;
    status: string; lastSyncedAt: string | null; createdAt: string;
  }> }>("/connectors/");
  return res.accounts.map((a) => ({
    id: a.id,
    provider: a.provider as Connector["provider"],
    email: a.email,
    displayName: a.email,
    status: a.status === "ACTIVE" ? "ACTIVE" as const
      : a.status === "DISCONNECTED" ? "DISCONNECTED" as const
      : "ERROR" as const,
    syncStatus: a.status === "ACTIVE" ? "IDLE" as const
      : a.status === "REAUTH_REQUIRED" || a.status === "DEGRADED" ? "FAILED" as const
      : "IDLE" as const,
    lastSyncAt: a.lastSyncedAt,
    connectedAt: a.createdAt,
  }));
}

export async function deleteConnector(accountId: string): Promise<void> {
  await apiRequest(`/connectors/${accountId}`, { method: "DELETE" });
}

export interface ConnectorHealth {
  provider: string;
  healthy: boolean;
}

export async function getConnectorHealth(): Promise<ConnectorHealth[]> {
  const res = await apiRequest<{ accounts: Array<{ provider: string; status: string; count: number }>; events: Array<{ provider: string; status: string; count: number }> }>("/connectors/health");
  return res.accounts.map((a) => ({
    provider: a.provider,
    healthy: a.status === "ACTIVE",
  }));
}

// ─── Mail (admin) ─────────────────────────────────────────────────────────────

export interface Mailbox extends MailboxStatusRow {
  displayName: string;
  userId: string;
  domain: string;
  storageUsedMb: number;
  storageLimitMb: number;
  sendSuspendedAt: string | null;
  createdAt: string;
}

export async function getAdminMailboxes(): Promise<Mailbox[]> {
  const res = await apiRequest<Array<{
    id: string; address: string; storageUsed: number; storageLimit: number;
    sendSuspendedAt: string | null; createdAt: string;
    displayName?: string | null;
    provisioningStatus?: ProvisioningStatus | null;
    provisioningError?: string | null;
    invitationStatus?: InvitationStatus | null;
    invitationError?: string | null;
    membership: { user: { displayName: string; email?: string; status?: string }; userId: string; status?: string } | null;
  }>>("/mail/admin/mailboxes");
  return res.map((m) => ({
    id: m.id,
    address: m.address,
    // The mailbox's own display name when it has one (hosted mailboxes);
    // otherwise the owner's name, as before.
    displayName: m.displayName ?? m.membership?.user?.displayName ?? m.address,
    userId: m.membership?.userId ?? "",
    domain: m.address.split("@")[1] ?? "",
    storageUsedMb: Math.round(m.storageUsed / 1048576),
    storageLimitMb: Math.round(m.storageLimit / 1048576),
    sendSuspendedAt: m.sendSuspendedAt,
    createdAt: m.createdAt,
    status: mailboxDisplayStatus(m),
    provisioningStatus: m.provisioningStatus ?? null,
    provisioningError: m.provisioningError ?? null,
    invitationStatus: m.invitationStatus ?? null,
    invitationError: m.invitationError ?? null,
    invitationRecipient: m.membership?.user?.email ?? null,
    membershipStatus: m.membership?.status ?? null,
  }));
}

export async function createAdminMailbox(membershipId: string): Promise<Mailbox> {
  const m = await apiRequest<{
    id: string; address: string; storageUsed: number; storageLimit: number;
    sendSuspendedAt: string | null; createdAt: string;
    membership: { user: { displayName: string }; userId: string };
  }>("/mail/admin/mailboxes", {
    method: "POST",
    body: { membershipId },
  });
  return {
    id: m.id,
    address: m.address,
    displayName: m.membership?.user?.displayName ?? m.address,
    userId: m.membership?.userId ?? "",
    domain: m.address.split("@")[1] ?? "",
    storageUsedMb: Math.round(m.storageUsed / 1048576),
    storageLimitMb: Math.round(m.storageLimit / 1048576),
    sendSuspendedAt: m.sendSuspendedAt,
    createdAt: m.createdAt,
    // The legacy path creates a database-only mailbox: no host, no invitation.
    status: m.sendSuspendedAt ? "SUSPENDED" : "ACTIVE",
    provisioningStatus: null,
    provisioningError: null,
    invitationStatus: null,
    invitationError: null,
    invitationRecipient: null,
    membershipStatus: null,
  };
}

/**
 * Deleting a mailbox is a step-up action (RBAC §2): the server refuses it
 * without a fresh password confirmation, so the token has to travel with it.
 * Without it every delete from this screen was refused with a 403.
 */
export async function deleteAdminMailbox(mailboxId: string, stepUpToken?: string): Promise<void> {
  await apiRequest(`/mail/admin/mailboxes/${mailboxId}`, { method: "DELETE", stepUpToken });
}

export async function updateMailboxSendingStatus(
  mailboxId: string,
  data: { suspended: boolean; reason?: string }
): Promise<void> {
  await apiRequest(`/mail/admin/mailboxes/${mailboxId}/sending`, {
    method: "PATCH",
    body: data,
  });
}

// ─── Lifecycle (exports & deletions) ──────────────────────────────────────────

export interface LifecycleRequest {
  id: string;
  type: "EXPORT" | "DELETION";
  status: string;
  reason: string | null;
  createdAt: string;
  job: { id: string; status: string; result: Record<string, unknown> | null } | null;
}

export async function getLifecycleRequests(): Promise<LifecycleRequest[]> {
  const res = await apiRequest<{ requests: LifecycleRequest[] }>("/lifecycle/");
  return res.requests;
}

export interface RequestExportInput {
  idempotencyKey: string;
  reason?: string;
}

export async function requestDataExport(input: RequestExportInput, stepUpToken?: string): Promise<void> {
  await apiRequest("/lifecycle/exports", { method: "POST", body: input, stepUpToken });
}

export interface RequestDeletionInput {
  idempotencyKey: string;
  reason?: string;
}

export async function requestDeletion(input: RequestDeletionInput, stepUpToken?: string): Promise<void> {
  await apiRequest("/lifecycle/deletions", { method: "POST", body: input, stepUpToken });
}

export async function cancelLifecycleRequest(requestId: string): Promise<void> {
  await apiRequest(`/lifecycle/${requestId}/cancel`, { method: "POST" });
}

export async function approveDeletion(requestId: string): Promise<void> {
  await apiRequest(`/lifecycle/${requestId}/approve`, { method: "POST" });
}

export async function confirmDeletion(
  requestId: string,
  data: { confirmation: string; tenantName: string }
): Promise<void> {
  await apiRequest(`/lifecycle/${requestId}/confirm-deletion`, { method: "POST", body: data });
}

export async function downloadExport(requestId: string, stepUpToken?: string): Promise<void> {
  return apiDownload(`/lifecycle/exports/${requestId}/download`, "zoiko-mail-export.json", stepUpToken);
}

// ─── Support access: grants, and the requests that produce them ─────────────
//
// One union under two names before the merge — SupportScopeType on this
// branch, SupportScopeType on main. Keeping main's, because that is what
// the rest of the merged tree already imports.

export type SupportScopeType =
  | "TENANT_DIAGNOSTICS"
  | "DNS_DIAGNOSTICS"
  | "DELIVERY_DIAGNOSTICS"
  | "AUDIT_READ"
  /** Putting one of a mailbox's own settings back. The only support write. */
  | "MAILBOX_ADMIN"
  /** Reading inside a mailbox. Asked for by name, approved by name. */
  | "MAIL_CONTENT";

export type SupportRequestStatus = "PENDING" | "APPROVED" | "DENIED" | "WITHDRAWN";

export interface SupportAccessRequest {
  id: string;
  reason: string;
  scopes: SupportScopeType[];
  requestedMinutes: number;
  status: SupportRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  grantId: string | null;
  supportMembership: {
    id: string;
    user: { id: string; email: string; displayName: string };
  };
  decidedBy: { id: string; email: string; displayName: string } | null;
  ticket: { id: string; ticketNumber: number; subject: string } | null;
}

export async function fetchSupportAccessRequests(
  status?: SupportRequestStatus
): Promise<{ requests: SupportAccessRequest[] }> {
  const q = status ? `?status=${status}` : "";
  return apiRequest<{ requests: SupportAccessRequest[] }>(`/support/access-requests${q}`);
}

/**
 * Approving is what writes the grant.
 *
 * Carries a step-up token because RBAC §2 marks "Approve support access"
 * high-risk and the capability is STEP_UP for Owner — the only role that
 * holds it. `minutes` may shorten the window the requester asked for; the
 * server refuses to lengthen it.
 */
export async function approveSupportAccessRequest(
  requestId: string,
  stepUpToken?: string,
  minutes?: number
): Promise<unknown> {
  return apiRequest(`/support/access-requests/${encodeURIComponent(requestId)}/approve`, {
    method: "POST",
    body: minutes ? { minutes } : {},
    stepUpToken,
  });
}

export async function denySupportAccessRequest(
  requestId: string,
  note?: string
): Promise<unknown> {
  return apiRequest(`/support/access-requests/${encodeURIComponent(requestId)}/deny`, {
    method: "POST",
    body: note ? { note } : {},
  });
}

// ─── Security alerts ─────────────────────────────────────────────────────────

/**
 * The workspace's security signals — a sign-in from a new device, a burst of
 * failed logins, a refresh token replayed, a password changed or reset.
 *
 * The screen that showed these was deleted in the PR #35 merge along with
 * the module behind it, and what stood here afterwards derived a lookalike
 * from audit events and connector status. This reads the real table.
 */
export type SecurityAlertType =
  | "NEW_DEVICE_LOGIN"
  | "FAILED_LOGIN_BURST"
  | "REFRESH_TOKEN_REUSE"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET"
  | "FORWARDING_EXTERNAL"
  | "MAILBOX_ACCESS_GRANTED";

export type AlertSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type AlertStatus = "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED";
export type AlertReviewAction = "ACKNOWLEDGE" | "RESOLVE" | "DISMISS";

export interface SecurityAlert {
  id: string;
  type: SecurityAlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  title: string;
  message: string;
  actorEmail: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  deviceLabel: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  actor: { id: string; email: string; displayName: string | null } | null;
  resolvedBy: { id: string; email: string; displayName: string | null } | null;
  /** Containment the server will accept for this alert now; empty once closed. */
  remediations?: RemediationAction[];
}

export interface SecurityAlertList {
  counts: Partial<Record<AlertStatus, number>>;
  openCount: number;
  alerts: SecurityAlert[];
}

export async function getSecurityAlerts(): Promise<SecurityAlertList> {
  const res = await apiRequest<SecurityAlertList>("/security-alerts");
  return { counts: res.counts ?? {}, openCount: res.openCount ?? 0, alerts: res.alerts ?? [] };
}

/** Acknowledge, resolve or dismiss one. The server records who decided. */
export async function reviewSecurityAlert(
  id: string,
  action: AlertReviewAction,
  note?: string
): Promise<void> {
  await apiRequest(`/security-alerts/${id}/review`, {
    method: "POST",
    // apiRequest stringifies the body itself, so passing a string here
    // double-encoded it: the server received a JSON *string* where it
    // expected an object, and the review never applied. Caught by driving
    // the screen in a browser rather than by reading the call.
    body: { action, ...(note ? { note } : {}) },
  });
}

// ─── Support access grants ───────────────────────────────────────────────────

export interface SupportGrant {
  id: string;
  supportMembershipId: string;
  supportUser: { id: string; email: string; displayName: string };
  approvedByUserId: string | null;
  approver: { id: string; email: string; displayName: string } | null;
  reason: string;
  ticketId: string | null;
  scopes: SupportScopeType[];
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateSupportGrantInput {
  supportMembershipId: string;
  reason: string;
  ticketId?: string;
  expiresInMinutes: number;
  scopes: SupportScopeType[];
}

export async function getSupportGrants(): Promise<SupportGrant[]> {
  const res = await apiRequest<{ grants: Array<{
    id: string;
    supportMembershipId: string;
    approvedByUserId: string | null;
    reason: string | null;
    ticketId: string | null;
    scopes: string[];
    expiresAt: string;
    revokedAt: string | null;
    createdAt: string;
    supportMembership: { user: { id: string; email: string; displayName: string } };
    approvedBy: { id: string; email: string; displayName: string } | null;
  }> }>("/support/access-grants");
  // The backend ships the support member and approver under their Prisma
  // relation names (`supportMembership.user`, `approvedBy`); the owner screen
  // expects `supportUser` / `approver`. Mapping here rather than in the page
  // keeps the page rendering the shape it always assumed (which previously
  // crashed on the raw payload with a TypeError on `supportUser`).
  return res.grants.map((g) => ({
    id: g.id,
    supportMembershipId: g.supportMembershipId,
    supportUser: g.supportMembership.user,
    approvedByUserId: g.approvedByUserId,
    approver: g.approvedBy,
    reason: g.reason ?? "",
    ticketId: g.ticketId,
    scopes: g.scopes as SupportScopeType[],
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt,
    createdAt: g.createdAt,
  }));
}

export async function createSupportGrant(input: CreateSupportGrantInput): Promise<SupportGrant> {
  return apiRequest<SupportGrant>("/support/access-grants", {
    method: "POST",
    body: input,
  });
}

export async function revokeSupportGrant(grantId: string): Promise<SupportGrant> {
  return apiRequest<SupportGrant>(`/support/access-grants/${grantId}`, {
    method: "DELETE",
  });
}

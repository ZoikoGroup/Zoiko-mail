/**
 * The slice of the Azure Communication Services Email management API this
 * backend relies on. It is the Azure Resource Manager (ARM) API, not
 * Microsoft Graph: Graph manages Microsoft 365, while an ACS Email domain is
 * an ARM resource under `Microsoft.Communication/emailServices/domains`.
 *
 * Every call here was exercised against the real service with the dedicated
 * management identity before this module was written (create a domain, read
 * its verification records and states, start verification, link it to the
 * Communication Service, create and delete a sender username).
 */

export type AzureAcsErrorCode =
  | "NOT_CONFIGURED"
  | "AUTH_FAILED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TIMEOUT"
  | "UNREACHABLE"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "INVALID_REQUEST"
  | "UNEXPECTED_RESPONSE";

/**
 * Errors are reduced to a code the caller can act on. Response bodies are not
 * copied into messages: only Azure's own short error code is kept, so nothing
 * a response happens to echo reaches a log line.
 */
export class AzureAcsError extends Error {
  constructor(
    message: string,
    readonly code: AzureAcsErrorCode,
    /** True when trying again later can succeed (rate limit, outage, in-progress conflict). */
    readonly retryable: boolean,
    readonly httpStatus?: number,
    /** Azure's own `error.code`, for example `ResourceNotFound`. Bounded; never a message. */
    readonly azureCode?: string
  ) {
    super(message);
    this.name = "AzureAcsError";
  }
}

/** The four DNS proofs Azure asks for before a domain may send. */
export const VERIFICATION_TYPES = ["Domain", "SPF", "DKIM", "DKIM2"] as const;
export type VerificationType = (typeof VERIFICATION_TYPES)[number];

export const VERIFIED = "Verified";

export interface AzureDnsRecord {
  type: "TXT" | "CNAME";
  /** Relative to the domain: `@` for the apex, otherwise the label(s). */
  name: string;
  value: string;
  ttl: number;
}

export interface AzureVerificationState {
  /** `NotStarted`, `VerificationRequested`, `VerificationInProgress`, `VerificationFailed`, `Verified`, ... */
  status: string;
  errorCode?: string;
}

export interface AzureDomain {
  name: string;
  /** `Succeeded` once the domain can be used; `Creating`/`Updating` while Azure works. */
  provisioningState: string;
  /** What to publish, by proof. Absent until Azure has generated them. */
  records: Partial<Record<VerificationType, AzureDnsRecord>>;
  states: Partial<Record<VerificationType, AzureVerificationState>>;
}

export interface AzureAcsConfig {
  tenantId: string;
  clientId: string;
  subscriptionId: string;
  resourceGroup: string;
  /** The Email Communication Service that owns the domains (`zoiko-email`). */
  emailService: string;
  /** The Communication Service domains are linked to for sending (`zoiko-acs`). */
  communicationService: string;
  timeoutMs: number;
  apiVersion: string;
}

export function isFullyVerified(domain: Pick<AzureDomain, "states">): boolean {
  return VERIFICATION_TYPES.every((type) => domain.states[type]?.status === VERIFIED);
}

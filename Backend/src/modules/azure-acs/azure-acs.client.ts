import { env } from "../../config/env.js";
import { getSecret, invalidateSecret } from "../../common/secrets/secrets.js";
import {
  AzureAcsError,
  VERIFICATION_TYPES,
  type AzureAcsConfig,
  type AzureAcsErrorCode,
  type AzureDnsRecord,
  type AzureDomain,
  type AzureVerificationState,
  type VerificationType,
} from "./azure-acs.types.js";

/**
 * Manages Azure Communication Services Email through Azure Resource Manager.
 *
 * Uses its own identity (`zoiko-acs-admin`, custom role limited to the email
 * resources) — NOT the SMTP identity the relay sends with. A leaked sending
 * credential therefore cannot create or delete domains, and the management
 * identity cannot send mail.
 *
 * Nothing here is mail-sending code. It only prepares Azure so the relay
 * accepts a domain: create the domain, say which DNS records prove it, ask
 * Azure to verify them, link the domain to the Communication Service, and
 * create sender usernames.
 */

const ARM = "https://management.azure.com";

function fail(message: string, code: AzureAcsErrorCode, retryable: boolean, httpStatus?: number, azureCode?: string): never {
  throw new AzureAcsError(message, code, retryable, httpStatus, azureCode);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Azure's own short error code, bounded and character-limited so it is safe to log. */
function azureErrorCode(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const code = body.error.code;
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : undefined;
}

export interface AzureAcsClientOptions {
  enabled?: boolean;
  config?: Partial<AzureAcsConfig>;
  /** Test seam: supplies the bearer token instead of the identity provider. */
  token?: () => Promise<string>;
  fetch?: typeof fetch;
  /** Test seam: replaces the wait between link retries. */
  sleep?: (ms: number) => Promise<void>;
}

/** Domain names are interpolated into a URL path: accept only a real hostname. */
export function assertDomainName(domain: string): string {
  const value = domain.trim().toLowerCase();
  if (value.length > 253 || !/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(value)) {
    fail("That is not a valid domain name", "INVALID_REQUEST", false);
  }
  return value;
}

/** ACS sender usernames: letters, digits, dots, hyphens, underscores. */
export function assertSenderName(name: string): string {
  const value = name.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(value)) {
    fail("That is not a valid sender username", "INVALID_REQUEST", false);
  }
  return value;
}

export class AzureAcsClient {
  readonly name = "AZURE_ACS" as const;
  /**
   * Linking is a read-modify-write of one list on the Communication Service.
   * Two links at once would each read the same list and the second write would
   * silently drop the first domain, so links run strictly one at a time.
   */
  private linkQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: AzureAcsClientOptions = {}) {}

  private cfg(): AzureAcsConfig {
    const o = this.options.config ?? {};
    const config: Partial<AzureAcsConfig> = {
      tenantId: o.tenantId ?? env.AZURE_TENANT_ID,
      clientId: o.clientId ?? env.AZURE_CLIENT_ID,
      subscriptionId: o.subscriptionId ?? env.AZURE_SUBSCRIPTION_ID,
      resourceGroup: o.resourceGroup ?? env.AZURE_RESOURCE_GROUP,
      emailService: o.emailService ?? env.AZURE_EMAIL_SERVICE,
      communicationService: o.communicationService ?? env.AZURE_COMM_SERVICE,
      timeoutMs: o.timeoutMs ?? env.AZURE_TIMEOUT_MS,
      apiVersion: o.apiVersion ?? env.AZURE_ACS_API_VERSION,
    };
    for (const key of ["tenantId", "clientId", "subscriptionId", "resourceGroup", "emailService", "communicationService"] as const) {
      if (!config[key]) fail("Azure Communication Services is not configured", "NOT_CONFIGURED", false);
    }
    return config as AzureAcsConfig;
  }

  isConfigured(): boolean {
    if (!(this.options.enabled ?? env.AZURE_ACS_ENABLED)) return false;
    try {
      this.cfg();
      return true;
    } catch {
      return false;
    }
  }

  // ── authentication ──────────────────────────────────────────────────────
  private cachedToken: { value: string; expiresAt: number } | null = null;

  private async token(): Promise<string> {
    if (this.options.token) return this.options.token();
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAt - 60_000 > now) return this.cachedToken.value;
    const config = this.cfg();
    let secret: string;
    try {
      secret = await getSecret(env.AZURE_CLIENT_SECRET_REF, { purpose: "Azure ACS management" });
    } catch {
      fail("The Azure client secret is not available in the secret store", "NOT_CONFIGURED", false);
    }
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: config.clientId,
          client_secret: secret,
          scope: `${ARM}/.default`,
        }).toString(),
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch {
      fail("Azure sign-in could not be reached", "UNREACHABLE", true);
    }
    if (!response.ok) {
      // A wrong or rotated secret: drop the cached copy so the next try re-reads it.
      invalidateSecret(env.AZURE_CLIENT_SECRET_REF);
      const retryable = response.status >= 500 || response.status === 429;
      fail("Azure rejected the management credentials", retryable ? "UNAVAILABLE" : "AUTH_FAILED", retryable, response.status);
    }
    const body = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!body || typeof body.access_token !== "string") fail("Azure sign-in returned an unexpected response", "UNEXPECTED_RESPONSE", true);
    const ttl = typeof body.expires_in === "number" ? body.expires_in : 3000;
    this.cachedToken = { value: body.access_token, expiresAt: now + ttl * 1000 };
    return body.access_token;
  }

  // ── transport ───────────────────────────────────────────────────────────
  private async http(
    method: "GET" | "PUT" | "PATCH" | "POST" | "DELETE",
    url: string,
    body?: unknown,
    options: { allow404?: boolean } = {}
  ): Promise<{ status: number; body: unknown }> {
    const config = this.cfg();
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${await this.token()}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      if (error instanceof AzureAcsError) throw error;
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      if (timedOut) fail("Azure did not respond in time", "TIMEOUT", true);
      fail("Azure could not be reached", "UNREACHABLE", true);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    const status = response.status;
    const code = azureErrorCode(parsed);
    if (status === 401) {
      this.cachedToken = null;
      fail("Azure rejected the management token", "AUTH_FAILED", false, 401, code);
    }
    if (status === 403) fail("The Azure management identity lacks the required permission", "FORBIDDEN", false, 403, code);
    if (status === 404) {
      if (options.allow404) return { status, body: parsed };
      fail("Azure does not have that resource", "NOT_FOUND", false, 404, code);
    }
    if (status === 409) fail("Azure is busy with that resource or it conflicts", "CONFLICT", true, 409, code);
    if (status === 429) fail("Azure is rate limiting requests", "RATE_LIMITED", true, 429, code);
    if (status >= 500) fail("Azure is unavailable", "UNAVAILABLE", true, status, code);
    if (status >= 400) fail("Azure refused the request", "INVALID_REQUEST", false, status, code);
    return { status, body: parsed };
  }

  private domainUrl(domain: string, suffix = ""): string {
    const c = this.cfg();
    return (
      `${ARM}/subscriptions/${encodeURIComponent(c.subscriptionId)}/resourceGroups/${encodeURIComponent(c.resourceGroup)}` +
      `/providers/Microsoft.Communication/emailServices/${encodeURIComponent(c.emailService)}` +
      `/domains/${assertDomainName(domain)}${suffix}?api-version=${encodeURIComponent(c.apiVersion)}`
    );
  }

  private serviceUrl(): string {
    const c = this.cfg();
    return (
      `${ARM}/subscriptions/${encodeURIComponent(c.subscriptionId)}/resourceGroups/${encodeURIComponent(c.resourceGroup)}` +
      `/providers/Microsoft.Communication/communicationServices/${encodeURIComponent(c.communicationService)}` +
      `?api-version=${encodeURIComponent(c.apiVersion)}`
    );
  }

  /** The full ARM resource id of a domain, which is what `linkedDomains` holds. */
  domainResourceId(domain: string): string {
    const c = this.cfg();
    return (
      `/subscriptions/${c.subscriptionId}/resourceGroups/${c.resourceGroup}` +
      `/providers/Microsoft.Communication/emailServices/${c.emailService}/domains/${assertDomainName(domain)}`
    );
  }

  // ── domains ─────────────────────────────────────────────────────────────
  private parseDomain(domain: string, body: unknown): AzureDomain {
    const props = isRecord(body) && isRecord(body.properties) ? body.properties : {};
    const records: AzureDomain["records"] = {};
    const states: AzureDomain["states"] = {};
    const rawRecords = isRecord(props.verificationRecords) ? props.verificationRecords : {};
    const rawStates = isRecord(props.verificationStates) ? props.verificationStates : {};
    for (const type of VERIFICATION_TYPES) {
      const record = rawRecords[type];
      if (isRecord(record) && typeof record.name === "string" && typeof record.value === "string" && typeof record.type === "string") {
        const dnsType = record.type.toUpperCase();
        if (dnsType === "TXT" || dnsType === "CNAME") {
          records[type] = {
            type: dnsType,
            name: record.name,
            value: record.value,
            ttl: typeof record.ttl === "number" ? record.ttl : 3600,
          } satisfies AzureDnsRecord;
        }
      }
      const state = rawStates[type];
      if (isRecord(state) && typeof state.status === "string") {
        states[type] = {
          status: state.status,
          ...(typeof state.errorCode === "string" ? { errorCode: state.errorCode.slice(0, 64) } : {}),
        } satisfies AzureVerificationState;
      }
    }
    return {
      name: domain,
      provisioningState: typeof props.provisioningState === "string" ? props.provisioningState : "Unknown",
      records,
      states,
    };
  }

  /** The domain as Azure holds it, or null if Azure has no such domain. */
  async getDomain(domain: string): Promise<AzureDomain | null> {
    const name = assertDomainName(domain);
    const result = await this.http("GET", this.domainUrl(name), undefined, { allow404: true });
    if (result.status === 404) return null;
    return this.parseDomain(name, result.body);
  }

  /**
   * Create the domain if it is not there. Idempotent: asking for a domain
   * that exists changes nothing and returns it, so a retried job is safe.
   */
  async ensureDomain(domain: string): Promise<AzureDomain> {
    const name = assertDomainName(domain);
    const existing = await this.getDomain(name);
    if (existing) return existing;
    await this.http("PUT", this.domainUrl(name), {
      location: "global",
      properties: { domainManagement: "CustomerManaged" },
    });
    // Creation is asynchronous; the records appear once Azure has finished.
    const created = await this.getDomain(name);
    if (!created) fail("Azure did not return the domain it just created", "UNEXPECTED_RESPONSE", true);
    return created;
  }

  /** Ask Azure to check one proof now rather than at its own pace. */
  async initiateVerification(domain: string, type: VerificationType): Promise<void> {
    if (!VERIFICATION_TYPES.includes(type)) fail("Unknown verification type", "INVALID_REQUEST", false);
    await this.http("POST", this.domainUrl(domain, "/initiateVerification"), { verificationType: type });
  }

  async deleteDomain(domain: string): Promise<void> {
    await this.http("DELETE", this.domainUrl(domain), undefined, { allow404: true });
  }

  // ── linking ─────────────────────────────────────────────────────────────
  async linkedDomainIds(): Promise<string[]> {
    const result = await this.http("GET", this.serviceUrl());
    const props = isRecord(result.body) && isRecord(result.body.properties) ? result.body.properties : {};
    return Array.isArray(props.linkedDomains) ? props.linkedDomains.filter((id): id is string => typeof id === "string") : [];
  }

  async isLinked(domain: string): Promise<boolean> {
    const wanted = this.domainResourceId(domain).toLowerCase();
    return (await this.linkedDomainIds()).some((id) => id.toLowerCase() === wanted);
  }

  /**
   * Add the domain to the Communication Service's linked list. Azure replaces
   * the list rather than appending, so the existing entries are read first
   * and written back with the new one. Serialised (see `linkQueue`).
   */
  linkDomain(domain: string): Promise<void> {
    const run = async () => {
      const wanted = this.domainResourceId(domain);
      const current = await this.linkedDomainIds();
      if (current.some((id) => id.toLowerCase() === wanted.toLowerCase())) return;
      await this.http("PATCH", this.serviceUrl(), { properties: { linkedDomains: [...current, wanted] } });
    };
    const next = this.linkQueue.then(run, run);
    this.linkQueue = next.catch(() => undefined);
    return next;
  }

  /** Remove a domain from the linked list, leaving the others as they are. */
  unlinkDomain(domain: string): Promise<void> {
    const run = async () => {
      const wanted = this.domainResourceId(domain).toLowerCase();
      const current = await this.linkedDomainIds();
      const kept = current.filter((id) => id.toLowerCase() !== wanted);
      if (kept.length === current.length) return;
      await this.http("PATCH", this.serviceUrl(), { properties: { linkedDomains: kept } });
    };
    const next = this.linkQueue.then(run, run);
    this.linkQueue = next.catch(() => undefined);
    return next;
  }

  // ── sender usernames ────────────────────────────────────────────────────
  /** Create the sender (`info` for info@domain). Idempotent: PUT replaces with the same value. */
  async ensureSender(domain: string, username: string, displayName?: string): Promise<void> {
    const name = assertSenderName(username);
    await this.http("PUT", this.domainUrl(domain, `/senderUsernames/${name}`), {
      properties: { username: name, displayName: (displayName ?? name).slice(0, 100) },
    });
  }

  async deleteSender(domain: string, username: string): Promise<void> {
    await this.http("DELETE", this.domainUrl(domain, `/senderUsernames/${assertSenderName(username)}`), undefined, { allow404: true });
  }
}

export const azureAcsClient = new AzureAcsClient();

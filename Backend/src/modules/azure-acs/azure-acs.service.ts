import { logger } from "../../config/logger.js";
import { azureAcsClient, assertDomainName, type AzureAcsClient } from "./azure-acs.client.js";
import {
  AzureAcsError,
  VERIFICATION_TYPES,
  VERIFIED,
  isFullyVerified,
  type AzureDomain,
  type VerificationType,
} from "./azure-acs.types.js";
import type { DnsZoneClient } from "../domain/providers/index.js";

/**
 * Keeps Azure Communication Services in step with the domains and mailboxes
 * the app already manages, so nobody runs Cloud Shell commands per domain.
 *
 * What the relay needs for a domain to send (each missing piece is a distinct
 * SMTP refusal, which is why all three exist):
 *   1. the domain exists in Azure and its DNS proofs are verified
 *   2. the domain is linked to the Communication Service      (501 5.1.7)
 *   3. the sender username exists, e.g. `info`                 (550 5.3.5)
 *
 * Design rules:
 *  - Nothing here may fail a user's request. Adding a domain or creating a
 *    mailbox must succeed whether or not Azure is reachable, so every entry
 *    point catches, logs a bounded reason, and returns a status instead.
 *  - Every step is idempotent and `reconcile` re-derives everything from
 *    Azure's own state. No new database columns are needed, and a retry, a
 *    restart or two overlapping calls converge on the same result.
 *  - Mail-sending itself is untouched. If ACS is replaced (it retires on
 *    30 Sept 2028) only this module and the client are swapped.
 */

/** One DNS record the relay needs published, in the shape the UI can show. */
export interface RelayDnsRecord {
  purpose: VerificationType;
  type: "TXT" | "CNAME";
  /** Fully qualified, for display and for the DNS provider. */
  fqdn: string;
  value: string;
  ttl: number;
  /**
   * SPF is covered by the platform's own merged record (DNS_SPF_EXTRA_INCLUDES),
   * because a domain may publish only one SPF record. It is listed so the UI
   * can explain it, and is never published separately.
   */
  coveredBy: "OWN_SPF_RECORD" | null;
}

export type RelayStatus =
  | { state: "DISABLED" }
  | { state: "ERROR"; code: string; retryable: boolean }
  | { state: "WAITING_FOR_DNS"; pending: VerificationType[]; records: RelayDnsRecord[] }
  | { state: "VERIFYING"; pending: VerificationType[] }
  | { state: "READY" };

/**
 * Azure names the apex record with the domain itself (not "@"), and the DKIM
 * records relative to it. Accept all three shapes so neither is doubled.
 */
const fqdnOf = (name: string, domain: string) => {
  const host = name.trim().toLowerCase().replace(/\.$/, "");
  if (host === "@" || host === "" || host === domain) return domain;
  return host.endsWith(`.${domain}`) ? host : `${host}.${domain}`;
};

/** Statuses meaning Azure is already working on a proof: do not restart it. */
const IN_FLIGHT = new Set(["VerificationRequested", "VerificationInProgress"]);

const RELAY_REFUSALS = [
  { pattern: /\b501\b.*5\.1\.7|sender domain has not been linked/i, fix: "link" as const },
  { pattern: /\b550\b.*5\.3\.5|sender'?s username is invalid/i, fix: "sender" as const },
];

export class AzureRelayService {
  constructor(private readonly client: Pick<AzureAcsClient, "isConfigured" | "ensureDomain" | "getDomain" | "initiateVerification" | "linkDomain" | "isLinked" | "ensureSender" | "deleteSender"> = azureAcsClient) {}

  enabled(): boolean {
    return this.client.isConfigured();
  }

  private records(domain: string, azure: AzureDomain): RelayDnsRecord[] {
    return VERIFICATION_TYPES.flatMap((purpose) => {
      const record = azure.records[purpose];
      if (!record) return [];
      return [{
        purpose,
        type: record.type,
        fqdn: fqdnOf(record.name, domain),
        value: record.value,
        ttl: record.ttl,
        coveredBy: purpose === "SPF" ? ("OWN_SPF_RECORD" as const) : null,
      }];
    });
  }

  /** What to publish for a domain, creating it in Azure first if needed. */
  async relayRecords(domainName: string): Promise<RelayDnsRecord[]> {
    const domain = assertDomainName(domainName);
    return this.records(domain, await this.client.ensureDomain(domain));
  }

  /**
   * Write Azure's proofs into the domain's DNS host. SPF is skipped on
   * purpose (see RelayDnsRecord.coveredBy). The apex TXT is added beside the
   * owner's other TXT records, never in place of them.
   */
  async publishRecords(domainName: string, zone: DnsZoneClient): Promise<{ published: number; failed: number }> {
    let published = 0;
    let failed = 0;
    for (const record of await this.relayRecords(domainName)) {
      if (record.coveredBy) continue;
      try {
        const current = await zone.get(record.type, record.fqdn);
        if (!current.some((value) => value.content === record.value)) {
          // CNAME holds one value; TXT keeps the neighbours.
          const next = record.type === "CNAME" ? [{ content: record.value }] : [...current, { content: record.value }];
          await zone.set(record.type, record.fqdn, next, record.ttl);
        }
        published++;
      } catch (error) {
        failed++;
        logger.warn({ domain: domainName, purpose: record.purpose, reason: reasonOf(error) }, "Could not publish an Azure relay record");
      }
    }
    return { published, failed };
  }

  /**
   * Move the domain one step closer to sending, from wherever it is now.
   * Safe to call as often as you like (on add, on every DNS synchronisation,
   * after a relay refusal).
   */
  async reconcile(domainName: string): Promise<RelayStatus> {
    if (!this.enabled()) return { state: "DISABLED" };
    try {
      const domain = assertDomainName(domainName);
      let azure = await this.client.ensureDomain(domain);
      // Azure fills in the records and states asynchronously after creation.
      if (azure.provisioningState !== "Succeeded" && Object.keys(azure.records).length === 0) {
        azure = (await this.client.getDomain(domain)) ?? azure;
      }

      const waiting = VERIFICATION_TYPES.filter((type) => azure.states[type]?.status !== VERIFIED);
      if (waiting.length > 0) {
        const failed = waiting.filter((type) => azure.states[type]?.status === "VerificationFailed");
        const inFlight = waiting.filter((type) => IN_FLIGHT.has(azure.states[type]?.status ?? ""));
        const idle = waiting.filter((type) => !inFlight.includes(type));
        // Ask Azure to look now. A proof whose DNS is not there yet simply
        // fails this check and is asked again on the next reconcile.
        for (const type of idle) {
          try {
            await this.client.initiateVerification(domain, type);
          } catch (error) {
            if (!(error instanceof AzureAcsError) || !error.retryable) throw error;
          }
        }
        // Failed with nothing in flight: normal until the records are published
        // and spread. Azure reads "missing" and "wrong" the same way, so the
        // caller keeps retrying and shows the records until it turns Verified.
        if (failed.length > 0 && inFlight.length === 0) {
          return { state: "WAITING_FOR_DNS", pending: waiting, records: this.records(domain, azure) };
        }
        return { state: "VERIFYING", pending: waiting };
      }

      if (isFullyVerified(azure)) await this.client.linkDomain(domain);
      return { state: "READY" };
    } catch (error) {
      return this.errorStatus(error, domainName);
    }
  }

  /**
   * The one call a domain hook makes: create in Azure, publish its proofs if
   * the app manages this domain's DNS, then take the next verification or link
   * step. `zone` is a factory so a MANUAL domain never touches a DNS host.
   * Never throws.
   */
  async prepareDomain(domainName: string, zone?: () => Promise<DnsZoneClient>): Promise<RelayStatus> {
    if (!this.enabled()) return { state: "DISABLED" };
    try {
      if (zone) {
        try {
          await this.publishRecords(domainName, await zone());
        } catch (error) {
          // The DNS host being unreachable must not stop Azure's own steps.
          logger.warn({ domain: domainName, reason: reasonOf(error) }, "Azure relay records were not published");
        }
      }
      return await this.reconcile(domainName);
    } catch (error) {
      return this.errorStatus(error, domainName);
    }
  }

  /** Create the sender username for a mailbox address. Never throws. */
  async ensureSenderFor(address: string, displayName?: string): Promise<{ ok: boolean }> {
    if (!this.enabled()) return { ok: false };
    try {
      const [local, host] = splitAddress(address);
      await this.client.ensureSender(host, local, displayName);
      return { ok: true };
    } catch (error) {
      this.errorStatus(error, address);
      return { ok: false };
    }
  }

  async removeSenderFor(address: string): Promise<void> {
    if (!this.enabled()) return;
    try {
      const [local, host] = splitAddress(address);
      await this.client.deleteSender(host, local);
    } catch (error) {
      this.errorStatus(error, address);
    }
  }

  /**
   * After a relay refusal: if the SMTP reply says the domain is not linked or
   * the sender username is missing, fix exactly that and report that a retry
   * is worthwhile. Anything else is left alone.
   */
  async healFromRelayError(error: unknown, fromAddress: string): Promise<boolean> {
    if (!this.enabled()) return false;
    const text = relayText(error);
    const hit = RELAY_REFUSALS.find((entry) => entry.pattern.test(text));
    if (!hit) return false;
    try {
      const [local, host] = splitAddress(fromAddress);
      if (hit.fix === "link") {
        const status = await this.reconcile(host);
        if (status.state !== "READY") return false;
      } else {
        await this.client.ensureSender(host, local);
      }
      return true;
    } catch (healError) {
      this.errorStatus(healError, fromAddress);
      return false;
    }
  }

  private errorStatus(error: unknown, subject: string): { state: "ERROR"; code: string; retryable: boolean } {
    const code = error instanceof AzureAcsError ? error.code : "UNEXPECTED";
    const retryable = error instanceof AzureAcsError ? error.retryable : true;
    // Only the code and Azure's own short code are logged, never a body.
    logger.warn({ subject, code, azureCode: error instanceof AzureAcsError ? error.azureCode : undefined }, "Azure relay step did not complete");
    return { state: "ERROR", code, retryable };
  }
}

function splitAddress(address: string): [string, string] {
  const at = address.lastIndexOf("@");
  if (at < 1) throw new AzureAcsError("That is not an email address", "INVALID_REQUEST", false);
  return [address.slice(0, at).toLowerCase(), address.slice(at + 1).toLowerCase()];
}

function relayText(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const e = error as { response?: unknown; message?: unknown; responseCode?: unknown };
  return [e.responseCode, e.response, e.message].filter((part) => typeof part === "string" || typeof part === "number").join(" ");
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export const azureRelayService = new AzureRelayService();

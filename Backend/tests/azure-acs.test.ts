import { describe, expect, it } from "vitest";
import { AzureAcsClient } from "../src/modules/azure-acs/azure-acs.client.js";
import { AzureRelayService } from "../src/modules/azure-acs/azure-acs.service.js";
import { AzureAcsError } from "../src/modules/azure-acs/azure-acs.types.js";
import { spfValue } from "../src/modules/domain/dns.records.js";

/**
 * The client and service against a fake of the Azure Resource Manager API for
 * ACS Email. The fake keeps state (domains, linked list, senders) and follows
 * the shapes observed from the real service, so these tests exercise real
 * sequences: create -> records -> verify -> link -> sender. Nothing reaches Azure.
 */

const SUB = "11111111-1111-1111-1111-111111111111";
const CONFIG = {
  tenantId: "22222222-2222-2222-2222-222222222222",
  clientId: "33333333-3333-3333-3333-333333333333",
  subscriptionId: SUB,
  resourceGroup: "rg-test",
  emailService: "email-svc",
  communicationService: "comm-svc",
  timeoutMs: 5000,
  apiVersion: "2023-04-01",
};

interface FakeDomain { states: Record<string, string>; senders: Set<string> }

function fakeArm(opts: { failLinkPatch?: boolean; apexAsDomain?: boolean } = {}) {
  const domains = new Map<string, FakeDomain>();
  let linked: string[] = ["/subscriptions/x/existing/domains/keep.example"];
  const calls: Array<{ method: string; path: string; body: any; auth: string | null }> = [];
  let patchesInFlight = 0;
  let maxPatchesInFlight = 0;

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ method, path: url.pathname, body, auth });
    const json = (status: number, data?: unknown) => new Response(data === undefined ? "" : JSON.stringify(data), { status });

    const dom = /\/emailServices\/email-svc\/domains\/([^/]+)(\/initiateVerification|\/senderUsernames\/([^/]+))?$/.exec(url.pathname);
    if (dom) {
      const name = dom[1]!;
      if (!dom[2]) {
        if (method === "PUT") {
          if (!domains.has(name)) domains.set(name, { states: { Domain: "NotStarted", SPF: "NotStarted", DKIM: "NotStarted", DKIM2: "NotStarted" }, senders: new Set() });
          return json(201, { name });
        }
        if (method === "GET") {
          const d = domains.get(name);
          if (!d) return json(404, { error: { code: "ResourceNotFound", message: "SECRET-LEAK-CHECK" } });
          return json(200, {
            properties: {
              provisioningState: "Succeeded",
              verificationRecords: {
                Domain: { type: "TXT", name: opts.apexAsDomain ? name : "@", value: `ms-domain-verification=${name}`, ttl: 3600 },
                SPF: { type: "TXT", name: opts.apexAsDomain ? name : "@", value: "v=spf1 include:spf.protection.outlook.com -all", ttl: 3600 },
                DKIM: { type: "CNAME", name: "selector1-azurecomm-prod-net._domainkey", value: "k1.example.net", ttl: 3600 },
                DKIM2: { type: "CNAME", name: "selector2-azurecomm-prod-net._domainkey", value: "k2.example.net", ttl: 3600 },
              },
              verificationStates: Object.fromEntries(Object.entries(d.states).map(([k, v]) => [k, { status: v }])),
            },
          });
        }
        if (method === "DELETE") { domains.delete(name); return json(200); }
      } else if (dom[2] === "/initiateVerification") {
        const d = domains.get(name);
        if (!d) return json(404, { error: { code: "ResourceNotFound" } });
        d.states[body.verificationType] = "VerificationRequested";
        return json(202);
      } else {
        const d = domains.get(name);
        if (!d) return json(404, { error: { code: "ResourceNotFound" } });
        if (method === "PUT") { d.senders.add(dom[3]!); return json(200, {}); }
        if (method === "DELETE") { d.senders.delete(dom[3]!); return json(200); }
      }
    }
    if (/\/communicationServices\/comm-svc$/.test(url.pathname)) {
      if (method === "GET") return json(200, { properties: { linkedDomains: linked } });
      if (method === "PATCH") {
        patchesInFlight++;
        maxPatchesInFlight = Math.max(maxPatchesInFlight, patchesInFlight);
        await new Promise((r) => setTimeout(r, 15));
        patchesInFlight--;
        if (opts.failLinkPatch) return json(500, {});
        linked = body.properties.linkedDomains; // replaces, as Azure does
        return json(200, {});
      }
    }
    return json(404, { error: { code: "NotFound" } });
  }) as typeof fetch;

  return { fetchImpl, domains, calls, linked: () => linked, maxPatches: () => maxPatchesInFlight,
    verify: (name: string, ...types: string[]) => { for (const t of types) domains.get(name)!.states[t] = "Verified"; } };
}

function setup(opts: { failLinkPatch?: boolean; enabled?: boolean; apexAsDomain?: boolean } = {}) {
  const arm = fakeArm(opts);
  const client = new AzureAcsClient({ enabled: opts.enabled ?? true, config: CONFIG, token: async () => "tok", fetch: arm.fetchImpl });
  return { arm, client, service: new AzureRelayService(client) };
}

describe("AzureAcsClient", () => {
  it("creates a domain once, returns Azure's records, and is idempotent", async () => {
    const { arm, client } = setup();
    const first = await client.ensureDomain("Example.COM");
    expect(first.name).toBe("example.com");
    expect(first.records.Domain?.value).toBe("ms-domain-verification=example.com");
    expect(first.records.DKIM?.type).toBe("CNAME");
    await client.ensureDomain("example.com");
    expect(arm.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(arm.calls.find((c) => c.method === "PUT")!.body).toEqual({ location: "global", properties: { domainManagement: "CustomerManaged" } });
    expect(arm.calls[0]!.auth).toBe("Bearer tok");
  });

  it("links without dropping existing domains, and not twice", async () => {
    const { arm, client } = setup();
    await client.ensureDomain("a.example");
    await client.linkDomain("a.example");
    await client.linkDomain("a.example");
    const linked = arm.linked();
    expect(linked).toHaveLength(2);
    expect(linked[0]).toContain("keep.example");
    expect(linked[1]).toBe(`/subscriptions/${SUB}/resourceGroups/rg-test/providers/Microsoft.Communication/emailServices/email-svc/domains/a.example`);
    expect(arm.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  });

  it("serialises concurrent links so none is lost", async () => {
    const { arm, client } = setup();
    await Promise.all(["a.example", "b.example", "c.example"].map((d) => client.ensureDomain(d)));
    await Promise.all(["a.example", "b.example", "c.example"].map((d) => client.linkDomain(d)));
    expect(arm.linked()).toHaveLength(4);
    expect(arm.maxPatches()).toBe(1);
  });

  it("rejects names that could change the request path", async () => {
    const { arm, client } = setup();
    for (const bad of ["../x", "a b.com", "evil.com/../../x", "nodot", "-a.com", "a.com?x=1"]) {
      await expect(client.getDomain(bad)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
    await expect(client.ensureSender("a.example", "bad/name")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(arm.calls).toHaveLength(0);
  });

  it("maps failures to codes without leaking response text", async () => {
    const { client } = setup({ failLinkPatch: true });
    await client.ensureDomain("a.example");
    const error = await client.linkDomain("a.example").catch((e) => e);
    expect(error).toBeInstanceOf(AzureAcsError);
    expect(error.code).toBe("UNAVAILABLE");
    expect(error.retryable).toBe(true);
    const missing = await client.ensureSender("nope.example", "info").catch((e) => e);
    expect(missing.code).toBe("NOT_FOUND");
    expect(JSON.stringify(missing)).not.toContain("SECRET-LEAK-CHECK");
    expect(missing.message).not.toContain("SECRET-LEAK-CHECK");
  });

  it("reports not configured when disabled or incomplete", () => {
    expect(new AzureAcsClient({ enabled: false, config: CONFIG }).isConfigured()).toBe(false);
    expect(new AzureAcsClient({ enabled: true, config: { ...CONFIG, resourceGroup: "" } }).isConfigured()).toBe(false);
    expect(new AzureAcsClient({ enabled: true, config: CONFIG }).isConfigured()).toBe(true);
  });
});

describe("AzureRelayService", () => {
  it("is a no-op when Azure automation is off", async () => {
    const { arm, service } = setup({ enabled: false });
    expect(await service.reconcile("a.example")).toEqual({ state: "DISABLED" });
    expect((await service.ensureSenderFor("info@a.example")).ok).toBe(false);
    expect(await service.healFromRelayError({ response: "501 5.1.7 sender domain has not been linked" }, "info@a.example")).toBe(false);
    expect(arm.calls).toHaveLength(0);
  });

  it("walks a domain from nothing to linked as DNS proofs verify", async () => {
    const { arm, service } = setup();
    const first = await service.reconcile("a.example");
    expect(first.state).toBe("VERIFYING");
    expect(arm.calls.filter((c) => c.path.endsWith("/initiateVerification")).map((c) => c.body.verificationType).sort()).toEqual(["DKIM", "DKIM2", "Domain", "SPF"]);
    expect(arm.linked()).toHaveLength(1);

    arm.verify("a.example", "Domain", "SPF", "DKIM");
    expect((await service.reconcile("a.example")).state).toBe("VERIFYING");
    expect(arm.linked()).toHaveLength(1); // not linked while one proof is open

    arm.verify("a.example", "DKIM2");
    expect(await service.reconcile("a.example")).toEqual({ state: "READY" });
    expect(arm.linked()).toHaveLength(2);
  });

  it("does not restart a proof Azure is already checking", async () => {
    const { arm, service } = setup();
    await service.reconcile("a.example");
    const before = arm.calls.filter((c) => c.path.endsWith("/initiateVerification")).length;
    await service.reconcile("a.example"); // all four are now VerificationRequested
    expect(arm.calls.filter((c) => c.path.endsWith("/initiateVerification")).length).toBe(before);
  });

  it("shows the records to publish when verification has failed", async () => {
    const { arm, service } = setup();
    await service.reconcile("a.example");
    arm.domains.get("a.example")!.states.DKIM = "VerificationFailed";
    arm.verify("a.example", "Domain", "SPF", "DKIM2");
    const status = await service.reconcile("a.example");
    expect(status.state).toBe("WAITING_FOR_DNS");
    if (status.state === "WAITING_FOR_DNS") {
      expect(status.records.map((r) => r.purpose)).toContain("DKIM");
      expect(status.records.find((r) => r.purpose === "SPF")!.coveredBy).toBe("OWN_SPF_RECORD");
      expect(status.records.find((r) => r.purpose === "DKIM")!.fqdn).toBe("selector1-azurecomm-prod-net._domainkey.a.example");
    }
  });

  it("publishes Azure's proofs beside existing TXT, skipping SPF", async () => {
    const { service } = setup();
    const store = new Map<string, string[]>([["TXT a.example", ["google-site-verification=abc", "v=spf1 include:_spf.zoikomail.com ~all"]]]);
    const zone = {
      zone: "a.example",
      get: async (type: string, fqdn: string) => (store.get(`${type} ${fqdn}`) ?? []).map((content) => ({ content })),
      set: async (type: string, fqdn: string, values: Array<{ content: string }>) => { store.set(`${type} ${fqdn}`, values.map((v) => v.content)); },
    };
    const result = await service.publishRecords("a.example", zone as never);
    expect(result).toEqual({ published: 3, failed: 0 });
    const apex = store.get("TXT a.example")!;
    expect(apex).toContain("google-site-verification=abc");
    expect(apex).toContain("ms-domain-verification=a.example");
    expect(apex.filter((v) => v.startsWith("v=spf1"))).toEqual(["v=spf1 include:_spf.zoikomail.com ~all"]);
    expect(store.get("CNAME selector1-azurecomm-prod-net._domainkey.a.example")).toEqual(["k1.example.net"]);
    await service.publishRecords("a.example", zone as never); // idempotent
    expect(store.get("TXT a.example")!.filter((v) => v.startsWith("ms-domain-verification"))).toHaveLength(1);
  });

  it("creates and removes sender usernames", async () => {
    const { arm, service } = setup();
    await service.reconcile("a.example");
    expect((await service.ensureSenderFor("Info@A.example", "Info")).ok).toBe(true);
    expect(arm.domains.get("a.example")!.senders.has("info")).toBe(true);
    await service.removeSenderFor("info@a.example");
    expect(arm.domains.get("a.example")!.senders.size).toBe(0);
  });

  it("never throws, even when Azure is down", async () => {
    const { service } = setup({ failLinkPatch: true });
    await service.reconcile("a.example");
    const status = await service.reconcile("bad name");
    expect(status).toMatchObject({ state: "ERROR", code: "INVALID_REQUEST" });
    expect((await service.ensureSenderFor("not-an-address")).ok).toBe(false);
  });

  it("self-heals only the two refusals it understands", async () => {
    const { arm, service } = setup();
    await service.reconcile("a.example");
    arm.verify("a.example", "Domain", "SPF", "DKIM", "DKIM2");

    expect(await service.healFromRelayError({ responseCode: 550, response: "550 5.3.5 sender's username is invalid" }, "info@a.example")).toBe(true);
    expect(arm.domains.get("a.example")!.senders.has("info")).toBe(true);

    expect(await service.healFromRelayError({ responseCode: 501, response: "501 5.1.7 sender domain has not been linked" }, "info@a.example")).toBe(true);
    expect(arm.linked()).toHaveLength(2);

    const before = arm.calls.length;
    expect(await service.healFromRelayError({ responseCode: 554, response: "554 mailbox full" }, "info@a.example")).toBe(false);
    expect(await service.healFromRelayError(new Error("socket hang up"), "info@a.example")).toBe(false);
    expect(arm.calls.length).toBe(before);
  });

  it("does not claim a heal for an unlinked domain that is still unverified", async () => {
    const { service } = setup();
    expect(await service.healFromRelayError({ response: "501 5.1.7 sender domain has not been linked" }, "info@new.example")).toBe(false);
  });
});

describe("record host names", () => {
  it("does not double the domain when Azure names the apex record with the domain itself", async () => {
    const { service } = setup({ apexAsDomain: true });
    const records = await service.relayRecords("noxxchicken.co.uk");
    expect(records.find((r) => r.purpose === "Domain")!.fqdn).toBe("noxxchicken.co.uk");
    expect(records.find((r) => r.purpose === "SPF")!.fqdn).toBe("noxxchicken.co.uk");
    expect(records.find((r) => r.purpose === "DKIM")!.fqdn).toBe("selector1-azurecomm-prod-net._domainkey.noxxchicken.co.uk");
  });
  it("still handles an @ apex", async () => {
    const { service } = setup();
    expect((await service.relayRecords("a.example")).find((r) => r.purpose === "Domain")!.fqdn).toBe("a.example");
  });
});

describe("SPF with extra includes", () => {
  const base = { mxHosts: [], spfInclude: "_spf.zoikomail.com", spfAll: "~all" as const, dmarcRua: null, autoconfigHost: null, ttl: 300 };
  it("keeps the platform include first and merges the extras", () => {
    expect(spfValue({ ...base, spfExtraIncludes: ["spf.protection.outlook.com"] })).toBe("v=spf1 include:_spf.zoikomail.com include:spf.protection.outlook.com ~all");
  });
  it("is unchanged without extras", () => {
    expect(spfValue(base)).toBe("v=spf1 include:_spf.zoikomail.com ~all");
    expect(spfValue({ ...base, spfExtraIncludes: ["_spf.zoikomail.com"] })).toBe("v=spf1 include:_spf.zoikomail.com ~all");
  });
});

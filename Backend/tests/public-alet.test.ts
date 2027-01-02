import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspect } from "node:util";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { prisma } from "../src/config/prisma.js";
import { setEmbedderForTests } from "../src/modules/public-alet/public-alet.embedding.js";
import { publicAletService, searchGroups } from "../src/modules/public-alet/public-alet.service.js";
import { createContentSchema } from "../src/modules/public-alet/public-alet.schema.js";
import { guestSessions } from "../src/modules/public-alet/public-alet.sessions.js";
import { looksLikeSecret } from "../src/modules/public-alet/secret-screen.js";
import { STARTER_CONTENT } from "../scripts/public-alet-starter-content.js";
import { authHeader, platformSignIn, registerUser } from "./helpers.js";

/**
 * The public chatbot: what an anonymous visitor can reach, and the approval
 * that decides what it may say.
 */
const app = createApp();
const PUBLIC = "/api/v1/public/alet";
const STAFF = "/api/v1/support/platform/public-alet";

const original = { ...env };
let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

const wording = (over: Record<string, unknown> = {}) => ({
  title: "Connect Microsoft 365",
  summary: "How connecting works.",
  body: { paragraphs: ["Connecting is done inside your workspace."], aliases: ["exchange"] },
  evidence: "Test evidence, not a real source.",
  owner: "Test content team",
  ...over,
});

beforeEach(async () => {
  env.PUBLIC_ALET_ENABLED = true;
  await prisma.publicAletContentVersion.deleteMany();
  await prisma.publicAletContent.deleteMany();
  await prisma.publicAletSwitch.deleteMany();
});
afterEach(() => {
  Object.assign(env, original);
});

async function seedPublished(over: Record<string, unknown> = {}, version: Record<string, unknown> = {}) {
  const input = createContentSchema.parse({ key: `g-${uid()}`, kind: "GUIDE", topic: "connections", ...wording(), ...over });
  const content = await prisma.publicAletContent.create({
    data: { key: input.key, kind: input.kind, topic: input.topic, displayRank: input.displayRank },
  });
  const row = await prisma.publicAletContentVersion.create({
    data: {
      contentId: content.id,
      version: 1,
      title: input.title,
      summary: input.summary,
      body: input.body,
      searchText: [input.title, input.summary, ...("paragraphs" in input.body ? [...input.body.paragraphs, ...input.body.aliases] : [])].join("\n"),
      evidence: input.evidence,
      requires: input.requires,
      status: "PUBLISHED",
      publishedAt: new Date(),
      ...version,
    },
  });
  return { key: input.key, id: row.id };
}

async function staff(role: "SUPPORT" | "SUPER_ADMIN") {
  const user = await registerUser(app, { email: `alet-${uid()}@zoiko.test` });
  await prisma.appUser.update({ where: { id: user.userId }, data: { platformRole: role } });
  const token = await platformSignIn(app, user.email, user.password, user.mfaSecret);
  const call = (method: "get" | "post" | "put", path: string, body?: object) =>
    request(app)[method](`${STAFF}${path}`).set(authHeader(token)).send(body);
  return { userId: user.userId, call };
}

const search = (body: object, ip = "203.0.113.1") =>
  request(app).post(`${PUBLIC}/help/search`).set("X-Forwarded-For", ip).send(body);

describe("switched off", () => {
  it("answers config but serves nothing while the setting is off", async () => {
    env.PUBLIC_ALET_ENABLED = false;
    const config = await request(app).get(`${PUBLIC}/config`).expect(200);
    expect(config.body.data.enabled).toBe(false);
    expect(config.body.data.links.support.url).toBe("mailto:support@zoikomail.com");
    for (const path of ["/help/topics", "/claims", "/capabilities", "/links/sign_in"]) {
      const res = await request(app).get(`${PUBLIC}${path}`).expect(503);
      expect(res.body.error.code).toBe("SERVICE_TEMP_UNAVAILABLE");
    }
  });
});

describe("what a visitor can read", () => {
  it("never lets a visitor see content that is not published and current", async () => {
    const draft = await seedPublished({}, { status: "DRAFT", publishedAt: null });
    const review = await seedPublished({}, { status: "REVIEW", publishedAt: null });
    const expired = await seedPublished({}, { expiresAt: new Date(Date.now() - 1000) });
    const live = await seedPublished();

    const list = await request(app).get(`${PUBLIC}/help/topics/connections`).expect(200);
    expect(list.body.data.guides.map((g: { key: string }) => g.key)).toEqual([live.key]);
    const found = await search({ query: "microsoft" }).expect(200);
    expect(found.body.data.results.map((g: { key: string }) => g.key)).toEqual([live.key]);

    // A draft key and an invented one are indistinguishable.
    for (const key of [draft.key, review.key, "never-existed"]) {
      const res = await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(404);
      expect(res.body.error).toEqual({ code: "SOURCE_UNVERIFIED", message: "No published guide was found." });
    }
    await request(app).get(`${PUBLIC}/help/articles/${expired.key}`).expect(410);
  });

  it("does not reveal evidence or staff ids", async () => {
    const { key } = await seedPublished();
    const res = await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(res.body)).not.toMatch(/evidence|UserId/i);
    expect(res.body.data).toMatchObject({ key, version: 1, reviewedAt: null });
  });

  it("lists only topics that have something published", async () => {
    await seedPublished();
    const res = await request(app).get(`${PUBLIC}/help/topics`).expect(200);
    expect(res.body.data.topics).toEqual([expect.objectContaining({ id: "connections", guideCount: 1 })]);
  });

  it("reports every trust topic, marking the ones nothing is approved for", async () => {
    await seedPublished({ kind: "CLAIM", topic: "privacy" });
    const res = await request(app).get(`${PUBLIC}/claims`).expect(200);
    const status = Object.fromEntries(res.body.data.topics.map((t: { id: string; status: string }) => [t.id, t.status]));
    expect(status).toMatchObject({ privacy: "PUBLISHED", assurance: "UNVERIFIED" });
  });

  it("does not serve a claim as a guide", async () => {
    const { key } = await seedPublished({ kind: "CLAIM", topic: "privacy" });
    await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(404);
  });
});

describe("search", () => {
  it("finds a guide by a word that means the same thing", async () => {
    const { key } = await seedPublished();
    const res = await search({ query: "how do I connect Outlook?" }).expect(200);
    expect(res.body.data.results[0].key).toBe(key);
  });

  it("returns nothing rather than a guide sharing one incidental word", async () => {
    await seedPublished();
    const res = await search({ query: "refund invoice workspace currency" }).expect(200);
    expect(res.body.data.results).toEqual([]);
  });

  it("copes with a question made only of common words, and with operators", async () => {
    await seedPublished();
    await search({ query: "how do the" }).expect(200);
    const res = await search({ query: "'); DROP TABLE x; -- & | ! <->" }).expect(200);
    expect(res.body.data.results).toEqual([]);
    expect(searchGroups("a | b & !c")).toEqual(["a", "b", "c"]);
  });

  it("pages without repeating a result", async () => {
    for (let i = 0; i < 10; i += 1) await seedPublished();
    const one = await search({ query: "microsoft" }).expect(200);
    const two = await search({ query: "microsoft", page: 2 }).expect(200);
    const keys = [...one.body.data.results, ...two.body.data.results].map((r: { key: string }) => r.key);
    expect(one.body.data.hasMore).toBe(true);
    expect(two.body.data.hasMore).toBe(false);
    expect(new Set(keys).size).toBe(10);
  });

  it("refuses blank, oversized and credential-like text without echoing it", async () => {
    await search({ query: "  " }).expect(400);
    await search({ query: "x".repeat(201) }).expect(400);
    const secret = await search({ query: "my password is Tr0ub4dor&3" }).expect(400);
    expect(secret.body.error.details).toEqual({ reason: "SENSITIVE_INPUT" });
    expect(JSON.stringify(secret.body)).not.toContain("Tr0ub4dor");
  });

  it("refuses a tenant, role or mailbox sent by the visitor", async () => {
    for (const extra of [{ tenantId: "x" }, { role: "OWNER" }, { mailboxId: "x" }]) {
      const refused = await search({ query: "microsoft", ...extra }).expect(403);
      expect(refused.body.error.code).toBe("GUEST_SCOPE_DENIED");
    }
    await search({ query: "microsoft", surprise: 1 }).expect(400);
  });

  it("limits each visitor separately", async () => {
    let last = 200;
    for (let i = 0; i <= env.PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX; i += 1) {
      last = (await search({ query: "microsoft" }, "203.0.113.99")).status;
    }
    expect(last).toBe(429);
    await search({ query: "microsoft" }, "203.0.113.98").expect(200);
  });

  it("still opens the chat for an address that has used up its other requests", async () => {
    const from = (path: string) => request(app).get(`${PUBLIC}${path}`).set("X-Forwarded-For", "203.0.113.97");
    const seen = new Set<number>();
    for (let i = 0; i <= env.PUBLIC_ALET_RATE_LIMIT_MAX; i += 1) seen.add((await from("/help/topics")).status);
    expect(seen).toContain(429);
    await from("/config").expect(200);
  });

  it("answers a malformed or oversized body as a bad request", async () => {
    const send = (body: string) =>
      request(app).post(`${PUBLIC}/help/search`).set("Content-Type", "application/json").send(body);
    await send("{").expect(400);
    await send(JSON.stringify({ query: "a".repeat(30_000) })).expect(413);
  });
});

describe("finding the right thing", () => {
  it("copes with a typing mistake, and says so", async () => {
    await seedPublished({ key: "g-ms", topic: "connections" });
    const found = (await search({ query: "conecting micosoft" }, "203.0.113.61").expect(200)).body.data;
    expect(found.results[0].key).toBe("g-ms");
    expect(found.corrected).toBe("connecting microsoft");
    expect((await search({ query: "mircosoft" }, "203.0.113.63")).body.data.corrected).toBe("microsoft");
    expect((await search({ query: "microsoft" }, "203.0.113.62")).body.data.corrected).toBeNull();
  });

  it("points a question with its own screen there, with the AI off", async () => {
    for (const [query, route] of [["how much is it", "plans"], ["my account was hacked", "security"], ["are you SOC 2 certified", "trust"], ["do you support gmail", "moving"], ["what is spf", null]]) {
      expect((await search({ query }, "203.0.113.63")).body.data.route).toBe(route);
    }
  });

  it("hides wording about a feature that is off here, everywhere", async () => {
    await seedPublished({ key: "g-domain", topic: "domains", requires: "custom_domain" });
    env.FLAG_CUSTOM_DOMAIN_ENABLED = true;
    expect((await search({ query: "microsoft" }, "203.0.113.64")).body.data.results).toHaveLength(1);
    env.FLAG_CUSTOM_DOMAIN_ENABLED = false;
    expect((await search({ query: "microsoft" }, "203.0.113.65")).body.data.results).toEqual([]);
    expect((await request(app).get(`${PUBLIC}/help/topics`)).body.data.topics).toEqual([]);
    await request(app).get(`${PUBLIC}/help/articles/g-domain`).expect(410);
  });

  it("says which kept items may still be shown", async () => {
    await seedPublished({ key: "g-live", topic: "features" });
    const ask = (refs: string[]) => request(app).post(`${PUBLIC}/help/current`).send({ refs });
    expect((await ask(["g-live@1", "g-live@2", "g-none@1"]).expect(200)).body.data.current).toEqual(["g-live@1"]);
    await ask([]).expect(400);
  });

  it("says when each reply was made and never puts a visitor's words in the log", async () => {
    const lines: unknown[] = [];
    const spies = (["info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => void lines.push(a)) as never));
    const reply = await search({ query: "my password is Canary-7731" }, "203.0.113.66").expect(400);
    await search({ query: "canaryword question" }, "203.0.113.67").expect(200);
    spies.forEach((s) => s.mockRestore());
    expect(Date.parse(reply.body.serverTime)).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(lines)).not.toMatch(/canary/i);
  });
});

describe("secret screening", () => {
  it("stops an ordinary email pasted from a mail app, but not a sentence", () => {
    expect(looksLikeSecret("From: Ann <ann@example.com>\nTo: Bo\nSubject: Offer")).toBe(true);
    expect(looksLikeSecret("Subject: folders are missing")).toBe(false);
    expect(looksLikeSecret("I moved mail from: work\nand it is fine")).toBe(false);
  });

  it.each(["my password is hunter22", "code 482913", "otp: 123456", "Bearer abcdefghijklmnop", "4111 1111 1111 1111", "sk-abcdefghijklmnopqrstuv"])(
    "stops %s",
    (text) => expect(looksLikeSecret(text)).toBe(true)
  );
  it.each(["I forgot my password", "my password is not working", "what is a verification code", "connect microsoft 365", "is my password safe"])(
    "allows %s",
    (text) => expect(looksLikeSecret(text)).toBe(false)
  );
});

describe("secrets that do not say what they are", () => {
  // Joined here, so that no scanner takes these made-up values for real ones.
  const made = (...parts: string[]) => parts.join("");
  it.each([
    ["a password with no verb", "password hunter22"],
    ["a password after a dash", "password - hunter22!"],
    ["a password in capitals and digits", "password: ABCD1234"],
    ["a password that starts with an article", "my password is the blue horse 9"],
    ["a sign-in pair", "login: jane pass: Sunny2024!"],
    ["a DNS sign-in", "cloudflare dns login admin / Sup3rPass!"],
    ["a password in Spanish", "mi contraseña es hunter22"],
    ["a password in French", "mot de passe: soleil99"],
    ["nothing but a code", " 482913 "],
    ["nothing but a spaced code", "482 913"],
    ["a recovery code", "my recovery code is ABCD-EFGH-2345"],
    ["a list of recovery codes", "recovery codes: k3jd-93kd k2ld-02ks"],
    ["a Groq key", made("gs", "k_", "a1B2".repeat(12))],
    ["a GitHub token", made("github", "_pat_", "a1B2".repeat(10))],
    ["a GitLab token", made("glp", "at-", "a1B2".repeat(5))],
    ["a Google access token", made("ya", "29.", "a0Af_".repeat(8))],
    ["a Google refresh token", made("1/", "/0g", "Ab3_".repeat(10))],
    ["a cloud key in a settings line", made("aws_secret_access", "_key=", "wJal/rXUt7".repeat(4))],
    ["a client secret", made("client", "_secret=", "abcdEFGH12345678")],
    ["an address with a password in it", made("https://admin:", "Sup3rPass@dns.example.com")],
    ["a social security number", "my ssn is 123-45-6789"],
  ])("stops %s", (_what, text) => expect(looksLikeSecret(text)).toBe(true));

  it.each([
    "what is a recovery code",
    "I lost my recovery codes",
    "where are my backup codes for 2 devices",
    "how do I change my password",
    "password reset link expired",
    "password reset takes 24 hours?",
    "reset password office365",
    "how to reset password for ann@example.com",
    "verification code not arriving after 10 minutes",
    "is the client secret stored safely?",
    "sign in / sign up on Windows 11",
    "connect Gmail / Outlook2019",
    "we have 25 people and 3 domains",
    "call me on 2026-12-30 at 10:30",
    "olvidé mi contraseña",
    "passwort vergessen",
    "see https://example.com:8080/help",
    "is port 993 or 143 right for IMAP?",
  ])("allows %s", (text) => expect(looksLikeSecret(text)).toBe(false));

  it("allows every sentence of the chatbot's own guides", () => {
    const refused = STARTER_CONTENT.flatMap((item) => {
      const { paragraphs = [], steps = [] } = item.body as { paragraphs?: string[]; steps?: string[] };
      return [item.title, item.summary, ...paragraphs, ...steps].filter(looksLikeSecret);
    });
    expect(refused).toEqual([]);
  });

  it("is quick on long text made to slow it down", () => {
    for (const part of ["password ", "a", "login / ", "a://a:", "1 ", "recovery code ", "token_", "contraseña es ", "A1-", "from: "]) {
      const started = performance.now();
      looksLikeSecret(part.repeat(Math.ceil(20_000 / part.length)));
      expect(performance.now() - started, part).toBeLessThan(1000);
    }
  });
});

describe("what only a named person may let through", () => {
  // Outside "test" the real search model would be loaded, and kept for later tests.
  beforeEach(() => setEmbedderForTests({ id: "none", passages: async () => [], query: async () => Promise.reject(new Error("no model")) }));
  afterEach(() => {
    Object.assign(env, original);
    setEmbedderForTests(null);
  });

  it("shows nothing in production that nobody approved, wherever it is read", async () => {
    const guide = await seedPublished();
    const claim = await seedPublished({ kind: "CLAIM", topic: "privacy" });
    await request(app).get(`${PUBLIC}/help/articles/${guide.key}`).expect(200);
    env.NODE_ENV = "production";
    await request(app).get(`${PUBLIC}/help/articles/${guide.key}`).expect(404);
    expect((await search({ query: "microsoft" }).expect(200)).body.data.results).toEqual([]);
    expect(JSON.stringify((await request(app).get(`${PUBLIC}/claims`).expect(200)).body.data)).not.toContain(claim.key);
    expect(JSON.stringify((await request(app).get(`${PUBLIC}/help/topics/connections`)).body)).not.toContain(guide.key);

    const approved = await seedPublished({}, { approvedByUserId: "00000000-0000-4000-8000-000000000001", approvedAt: new Date() });
    await request(app).get(`${PUBLIC}/help/articles/${approved.key}`).expect(200);
    expect((await search({ query: "microsoft" }).expect(200)).body.data.results.map((g: { key: string }) => g.key)).toEqual([approved.key]);
  });
});

describe("what is written to the server's log", () => {
  it("never holds what a visitor typed, in an address, a body or an error", async () => {
    const canary = "canary-7f3a-typed-by-a-visitor";
    const lines: unknown[] = [];
    const spies = (["info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void lines.push(args)) as never));
    try {
      await request(app).get(`${PUBLIC}/help/articles/${canary}`);
      await request(app).get(`${PUBLIC}/help/topics/${canary}`);
      await request(app).get(`${PUBLIC}/links/${canary}`);
      await request(app).get(`${PUBLIC}/${canary}?q=${canary}`);
      await request(app).get(`/API/v1/Public/Alet/help/articles/${canary}`);
      await search({ query: canary });
      await search({ query: `my password is ${canary}1` }).expect(400);
      // A fault inside a route is logged with its address too.
      const broken = vi.spyOn(publicAletService, "guide").mockRejectedValue(new Error("broken"));
      await request(app).get(`${PUBLIC}/help/articles/${canary}`).expect(500);
      broken.mockRestore();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    const written = inspect(lines, { depth: 8 });
    expect(written).toContain("Unhandled request error");
    expect(written).toContain("/api/v1/public/alet/help/articles/:");
    expect(written).not.toContain(canary);
  });
});

describe("links and getting started", () => {
  it("resolves only named destinations", async () => {
    const ok = await request(app).get(`${PUBLIC}/links/sign_in`).expect(200);
    expect(ok.body.data.url).toBe(new URL("/login", env.APP_URL).toString());
    await request(app).get(`${PUBLIC}/links/${encodeURIComponent("https://evil.test")}`).expect(400);
    await request(app).get(`${PUBLIC}/links/contact_sales`).expect(404);
  });

  it("never hands out an http address in production", async () => {
    env.NODE_ENV = "production";
    env.APP_URL = "http://mail.example";
    await request(app).get(`${PUBLIC}/links/sign_in`).expect(404);
    env.APP_URL = "https://mail.example";
    await request(app).get(`${PUBLIC}/links/sign_in`).expect(200);
  });

  it("offers four routes in order, and no button for a feature that is off", async () => {
    await seedPublished({ key: "use-your-own-domain", topic: "domains" });
    env.FLAG_CUSTOM_DOMAIN_ENABLED = false;
    const res = await request(app).get(`${PUBLIC}/capabilities`).expect(200);
    const routes = res.body.data.routes;
    expect(routes.map((r: { id: string }) => r.id)).toEqual(["create_workspace", "accept_invitation", "connect_email", "use_domain"]);
    expect(routes[3]).toMatchObject({ guideKey: "use-your-own-domain", action: null });
    expect(routes[0]).toMatchObject({ guideKey: null, action: { key: "create_workspace" } });
  });
});

describe("approval", () => {
  it("is for Zoiko staff only", async () => {
    const owner = await registerUser(app, { email: `alet-owner-${uid()}@zoiko.test` });
    await request(app).get(STAFF).expect(401);
    await request(app).get(STAFF).set(authHeader(owner.accessToken)).expect(403);
  });

  it("needs a named owner and a review date on everything", async () => {
    const author = await staff("SUPER_ADMIN");
    const reviewer = await staff("SUPER_ADMIN");
    const make = async (over: object, item: object = { kind: "CLAIM", topic: "privacy" }) => (await author.call("post", "/content", { key: `c-${uid()}`, ...item, ...wording(over as Record<string, unknown>) }).expect(201)).body.data.id as string;
    await author.call("post", `/versions/${await make({ owner: null })}/submit`).expect(409);
    for (const item of [undefined, { kind: "GUIDE", topic: "features" }]) {
      const undated = await make({}, item);
      await author.call("post", `/versions/${undated}/submit`).expect(200);
      await reviewer.call("post", `/versions/${undated}/approve`).expect(409);
    }
    const dated = await make({ expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    await author.call("post", `/versions/${dated}/submit`).expect(200);
    await reviewer.call("post", `/versions/${dated}/approve`).expect(200);
    const { audits } = (await author.call("get", "/").expect(200)).body.data;
    expect(audits[0].actor).toContain("@");
  });

  it("leads from a withdrawn guide to its replacement, once that is published", async () => {
    const agent = await staff("SUPPORT");
    const { id } = await seedPublished({ key: "g-old", topic: "features" });
    await agent.call("post", `/versions/${id}/withdraw`, { reason: "Replaced", replacementKey: "g-none" }).expect(409);
    await seedPublished({ key: "g-new", topic: "features", title: "The new guide" });
    await agent.call("post", `/versions/${id}/withdraw`, { reason: "Replaced", replacementKey: "g-new" }).expect(200);
    const read = async () => (await request(app).get(`${PUBLIC}/help/articles/g-old`).expect(410)).body.error.details;
    expect(await read()).toEqual({ replacement: { key: "g-new", title: "The new guide" } });
    await prisma.publicAletContentVersion.updateMany({ where: { content: { key: "g-new" } }, data: { status: "WITHDRAWN" } });
    expect((await read())?.replacement).toBeUndefined();
  });

  it("takes two people to publish, and withdrawal is immediate", async () => {
    const author = await staff("SUPER_ADMIN");
    const reviewer = await staff("SUPER_ADMIN");
    const agent = await staff("SUPPORT");
    const key = `guide-${uid()}`;

    const created = await author.call("post", "/content", { key, kind: "GUIDE", topic: "connections", ...wording({ expiresAt: new Date(Date.now() + 86_400_000).toISOString() }) }).expect(201);
    const id = created.body.data.id as string;
    await reviewer.call("post", `/versions/${id}/publish`).expect(409);
    await author.call("post", `/versions/${id}/submit`).expect(200);
    await author.call("post", `/versions/${id}/approve`).expect(403);
    await agent.call("post", `/versions/${id}/approve`).expect(403);
    await reviewer.call("post", `/versions/${id}/approve`).expect(200);
    await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(404);
    await reviewer.call("post", `/versions/${id}/publish`).expect(200);
    const live = await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(200);
    expect(live.body.data.reviewedAt).toBeTruthy();

    // A correction replaces the live version only once it is published too.
    const v2 = await agent.call("post", `/versions/${id}/revise`, wording({ title: "Connect Microsoft 365 mail" , expiresAt: new Date(Date.now() + 86_400_000).toISOString() })).expect(201);
    await agent.call("post", `/versions/${id}/revise`, wording()).expect(409);
    const id2 = v2.body.data.id as string;
    await agent.call("post", `/versions/${id2}/submit`).expect(200);
    await reviewer.call("post", `/versions/${id2}/approve`).expect(200);
    expect((await request(app).get(`${PUBLIC}/help/articles/${key}`)).body.data.version).toBe(1);
    await reviewer.call("post", `/versions/${id2}/publish`).expect(200);
    expect((await request(app).get(`${PUBLIC}/help/articles/${key}`)).body.data.version).toBe(2);

    await agent.call("post", `/versions/${id2}/withdraw`, { reason: "Steps are wrong" }).expect(200);
    const gone = await request(app).get(`${PUBLIC}/help/articles/${key}`).expect(410);
    expect(gone.body.error.code).toBe("SOURCE_WITHDRAWN");
    expect((await search({ query: "microsoft" }, "203.0.113.90")).body.data.results).toEqual([]);

    const events = await prisma.publicAletAuditEvent.findMany({ where: { contentKey: key }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.eventType)).toEqual([
      "CONTENT_DRAFTED", "CONTENT_SUBMITTED", "CONTENT_APPROVED", "CONTENT_PUBLISHED",
      "CONTENT_DRAFTED", "CONTENT_SUBMITTED", "CONTENT_APPROVED", "CONTENT_PUBLISHED", "CONTENT_WITHDRAWN",
    ]);
    await expect(prisma.publicAletAuditEvent.deleteMany({ where: { contentKey: key } })).rejects.toThrow(/append-only/);
  });

  it("stops a former super admin whose token has not expired", async () => {
    const author = await staff("SUPPORT");
    const former = await staff("SUPER_ADMIN");
    const created = await author.call("post", "/content", { key: `f-${uid()}`, kind: "GUIDE", topic: "features", ...wording() }).expect(201);
    await author.call("post", `/versions/${created.body.data.id}/submit`).expect(200);
    await prisma.appUser.update({ where: { id: former.userId }, data: { platformRole: "SUPPORT" } });
    await former.call("post", `/versions/${created.body.data.id}/approve`).expect(403);
  });

  it("fixes the wording once it leaves draft, even against a direct database write", async () => {
    const { id } = await seedPublished();
    await expect(
      prisma.publicAletContentVersion.update({ where: { id }, data: { title: "Changed" } })
    ).rejects.toThrow(/cannot be edited/);
  });

  it("refuses HTML, typed web addresses and hidden characters", async () => {
    const agent = await staff("SUPPORT");
    for (const text of ["<img src=x onerror=alert(1)>", "Go to https://evil.test", "safe\u202Egnp.exe"]) {
      await agent
        .call("post", "/content", { key: `x-${uid()}`, kind: "GUIDE", topic: "features", ...wording({ body: { paragraphs: [text] } }) })
        .expect(400);
    }
  });

  it("lets any staff member stop the chatbot, and only a super admin restart it", async () => {
    const agent = await staff("SUPPORT");
    const lead = await staff("SUPER_ADMIN");
    await agent.call("put", "/switches", { key: "chat", disabled: true, reason: "Incident drill" }).expect(200);
    expect((await request(app).get(`${PUBLIC}/config`)).body.data.enabled).toBe(false);
    await request(app).get(`${PUBLIC}/help/topics`).expect(503);
    await agent.call("put", "/switches", { key: "chat", disabled: false, reason: "Drill over" }).expect(403);
    await lead.call("put", "/switches", { key: "chat", disabled: false, reason: "Drill over" }).expect(200);
    await request(app).get(`${PUBLIC}/help/topics`).expect(200);

    await agent.call("put", "/switches", { key: "link:sign_in", disabled: true, reason: "Page is broken" }).expect(200);
    await request(app).get(`${PUBLIC}/links/sign_in`).expect(404);
  });
});

describe("isolation", () => {
  const dir = resolve(process.cwd(), "src/modules/public-alet");
  const sources = readdirSync(dir).map((file) => readFileSync(resolve(dir, file), "utf8"));

  it("imports no other module of the product", () => {
    for (const source of sources) {
      const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
      expect(imports.filter((path) => path.startsWith("../") && !/^\.\.\/\.\.\/(common|config)\//.test(path))).toEqual([]);
    }
  });

  it("touches only its own tables, apart from checking a publisher's role", () => {
    const models = new Set(sources.flatMap((s) => [...s.matchAll(/\b(?:prisma|tx)\.([a-z]\w+)\./g)].map((m) => m[1]!)));
    expect([...models].filter((m) => !m.startsWith("publicAlet"))).toEqual(["appUser"]);
  });

  it("has no foreign key from a public table to customer data", async () => {
    const rows = await prisma.$queryRaw<Array<{ target: string }>>`
      SELECT confrelid::regclass::text AS target FROM pg_constraint
      WHERE contype = 'f' AND conrelid::regclass::text LIKE 'public_alet_%'`;
    expect(rows.map((r) => r.target).sort()).toEqual(["public_alet_content", "public_alet_content_versions", "public_alet_sessions"]);
  });
});

describe("isolation of the chat window", () => {
  const dir = resolve(process.cwd(), "../Frontend/components/public-alet");
  const files = readdirSync(dir).filter((file) => /\.tsx?$/.test(file));

  it("uses none of the app's code that knows who is signed in", () => {
    const allowed = new Set(["react", "react-dom", "lucide-react", "next/dynamic", "next/navigation", "@/lib/config"]);
    for (const file of files) {
      const source = readFileSync(resolve(dir, file), "utf8");
      const imports = [...source.matchAll(/(?:from|import\()\s*"([^"]+)"/g)].map((m) => m[1]!);
      // The part that places the chat in the app reads who is signed in, to keep
      // each person's history apart. Only that id goes on to the chat itself.
      const mount = file === "PublicAletMount.tsx" ? ["@/lib/auth-storage"] : [];
      if (mount.length) {
        expect(source.match(/getAccessToken\(\)/g)).toEqual(["getAccessToken()"]);
        expect(source).toContain("personOf(getAccessToken())");
        for (const [tag] of source.matchAll(/<PublicAlet\b[^>]*>/g)) expect(tag).not.toMatch(/token/i);
      }
      expect(imports.filter((path) => !path.startsWith("./") && !allowed.has(path) && !mount.includes(path)), file).toEqual([]);
      // Only the kept conversations use the browser's storage, and nothing else of the app's.
      if (file === "history.ts") expect(source).not.toMatch(/sessionStorage|document\.cookie|indexedDB|token/i);
      else expect(source, file).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
    }
  });

  it("screens for secrets with the same patterns as the API", () => {
    const patterns = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "").split("const PATTERNS")[1];
    expect(patterns(resolve(dir, "secret-screen.ts"))).toBe(
      patterns(resolve(process.cwd(), "src/modules/public-alet/secret-screen.ts"))
    );
  });
});

describe("guest sessions", () => {
  const start = (body: object = {}) => request(app).post(`${PUBLIC}/sessions`).send(body);
  const end = (token: string) => request(app).delete(`${PUBLIC}/sessions/current`).set("X-Alet-Session", token);
  const rows = () => prisma.publicAletSession.findMany();

  beforeEach(async () => {
    env.PUBLIC_ALET_SESSION_MINUTES = 30;
    await prisma.publicAletSession.deleteMany();
  });

  it("creates none until somebody has decided how long they last", async () => {
    env.PUBLIC_ALET_SESSION_MINUTES = undefined;
    expect((await request(app).get(`${PUBLIC}/config`)).body.data.sessions).toBe(false);
    await start().expect(503);
    expect(await rows()).toEqual([]);
  });

  it("stores a hash and nothing about the visitor", async () => {
    const res = await start().set("User-Agent", "Canary-Browser").set("X-Forwarded-For", "198.51.100.77").expect(201);
    const [row] = await rows();
    expect(Object.keys(row!).sort()).toEqual(["createdAt", "expiresAt", "id", "locale", "questions", "tokenHash"]);
    expect(JSON.stringify(row)).not.toMatch(/Canary|198\.51/);
    expect(JSON.stringify(row)).not.toContain(res.body.data.token);
  });

  it("refuses a role, tenant or unreviewed language", async () => {
    for (const body of [{ tenantId: "x" }, { role: "OWNER" }]) await start(body).expect(403);
    await start({ locale: "xx-XX" }).expect(400);
  });

  it("opens no part of the signed-in product", async () => {
    const { token } = (await start().expect(201)).body.data;
    for (const path of ["/api/v1/auth/me", "/api/v1/mail/messages", "/api/v1/support/platform/public-alet"]) {
      await request(app).get(path).set(authHeader(token)).set("X-Alet-Session", token).expect(401);
    }
  });

  it("deletes the record on ending, answers the same for any token, and works while stopped", async () => {
    const { token } = (await start().expect(201)).body.data;
    env.PUBLIC_ALET_ENABLED = false;
    const first = await end(token).expect(200);
    const again = await end(token).expect(200);
    const invented = await end(`pa_${"x".repeat(43)}`).expect(200);
    expect(again.body.data).toEqual(first.body.data);
    expect(invented.body.data).toEqual(first.body.data);
    expect(await rows()).toEqual([]);
  });

  it("removes expired sessions and leaves current ones", async () => {
    await start().expect(201);
    await prisma.publicAletSession.create({ data: { tokenHash: "old", locale: "en-US", expiresAt: new Date(Date.now() - 1) } });
    expect(await guestSessions.deleteExpired()).toBe(1);
    expect(await rows()).toHaveLength(1);
  });
});

describe("doing something once", () => {
  const KEY_ONE = "7b0b1f0e-6a55-4c5e-9d6b-3f6d5a1c0001";
  let token = "";
  // Stands in for a submission: a write the action makes through `tx`.
  const work = async (tx: { publicAletSwitch: typeof prisma.publicAletSwitch }) => {
    const key = `made-${uid()}`;
    await tx.publicAletSwitch.create({ data: { key, reason: "test record", updatedByUserId: KEY_ONE } });
    return { reference: key };
  };
  const made = () => prisma.publicAletSwitch.count({ where: { key: { startsWith: "made-" } } });
  const send = (over: Partial<Parameters<typeof guestSessions.once>[0]> = {}, act = work) =>
    guestSessions.once({ token, action: "test", key: KEY_ONE, input: { topic: "a" }, ...over }, act);

  beforeEach(async () => {
    env.PUBLIC_ALET_SESSION_MINUTES = 30;
    await prisma.publicAletSession.deleteMany();
    token = (await guestSessions.start("en-US")).token;
  });

  it("makes one record from ten copies sent together", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => send()));
    expect(await made()).toBe(1);
    expect(new Set(results.map((r) => r.receipt.reference)).size).toBe(1);
    expect(results.filter((r) => !r.repeated)).toHaveLength(1);
  });

  it("refuses the same key with different contents", async () => {
    await send();
    await expect(send({ input: { topic: "b" } })).rejects.toMatchObject({ statusCode: 409 });
    await expect(send({ action: "other" })).rejects.toMatchObject({ statusCode: 409 });
    expect(await made()).toBe(1);
  });

  it("saves nothing when the work fails, so the same request can be retried", async () => {
    const failing = async (tx: Parameters<typeof work>[0]) => {
      await work(tx);
      throw new Error("lost connection");
    };
    await expect(send({}, failing)).rejects.toThrow("lost connection");
    expect(await made()).toBe(0);
    expect(await guestSessions.outcome(token, KEY_ONE)).toEqual({ progress: null, saved: false, receipt: null });
    expect((await send()).repeated).toBe(false);
  });

  it("does not say 'not saved' about a request that is still being saved", async () => {
    let begun = () => {};
    const started = new Promise<void>((done) => (begun = done));
    const slow = send({}, async (tx) => {
      begun();
      await new Promise((done) => setTimeout(done, 300));
      return work(tx);
    });
    await started;
    expect((await guestSessions.outcome(token, KEY_ONE)).saved).toBe(true);
    await slow;
  });

  it("keeps visitors apart and stores no copy of what was sent", async () => {
    await send({ input: { note: "canary-text" } });
    const other = (await guestSessions.start("en-US")).token;
    expect((await guestSessions.outcome(other, KEY_ONE)).saved).toBe(false);
    expect(JSON.stringify(await prisma.publicAletAction.findMany())).not.toContain("canary-text");
  });

  it("refuses an ended or expired session, and forgets its receipts", async () => {
    await send();
    await prisma.publicAletSession.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    await expect(send()).rejects.toMatchObject({ statusCode: 401, code: "GUEST_SESSION_ENDED" });
    await guestSessions.end(token);
    await expect(guestSessions.outcome(token, KEY_ONE)).rejects.toMatchObject({ statusCode: 401 });
    expect(await prisma.publicAletAction.count()).toBe(0);
  });
});

describe("starter wording", () => {
  it("is valid, unique and searchable by the words people use", async () => {
    const parsed = STARTER_CONTENT.map((item) => createContentSchema.parse(item));
    expect(new Set(parsed.map((p) => p.key)).size).toBe(parsed.length);
    for (const item of parsed) await seedPublished(item);
    const top = async (query: string) => (await search({ query }, "203.0.113.50")).body.data.results[0]?.key;
    expect(await top("connect my Outlook")).toBe("connect-existing-email");
    expect(await top("I forgot my password")).toBe("forgot-your-password");
    expect(await top("how do I sign up")).toBe("create-a-workspace");
    const stuck = (await search({ query: "can't sign in" }, "203.0.113.50")).body.data.results.map((r: { key: string }) => r.key);
    expect(stuck).toContain("cannot-sign-in");
    const how = (await search({ query: "how to sign in" }, "203.0.113.50")).body.data.results.map((r: { key: string }) => r.key);
    expect(how.slice(0, 2)).toContain("sign-in");
    expect(await top("use my own domain")).toBe("use-your-own-domain");
    expect(await top("my invitation expired")).toBe("accept-an-invitation");
    expect(await top("are you SOC 2 certified")).toBeUndefined();
    expect(await top("how much does it cost")).toBeUndefined();
  });
});

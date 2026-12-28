import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/config/prisma.js";
import { searchGroups } from "../src/modules/public-alet/public-alet.service.js";
import { createContentSchema } from "../src/modules/public-alet/public-alet.schema.js";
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
      searchText: [input.title, input.summary, ...input.body.paragraphs, ...input.body.aliases].join("\n"),
      evidence: input.evidence,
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
      await search({ query: "microsoft", ...extra }).expect(400);
    }
  });

  it("limits each visitor separately", async () => {
    let last = 200;
    for (let i = 0; i <= env.PUBLIC_ALET_SEARCH_RATE_LIMIT_MAX; i += 1) {
      last = (await search({ query: "microsoft" }, "203.0.113.99")).status;
    }
    expect(last).toBe(429);
    await search({ query: "microsoft" }, "203.0.113.98").expect(200);
  });

  it("answers a malformed or oversized body as a bad request", async () => {
    const send = (body: string) =>
      request(app).post(`${PUBLIC}/help/search`).set("Content-Type", "application/json").send(body);
    await send("{").expect(400);
    await send(JSON.stringify({ query: "a".repeat(6000) })).expect(413);
  });
});

describe("secret screening", () => {
  it.each(["my password is hunter22", "code 482913", "otp: 123456", "Bearer abcdefghijklmnop", "4111 1111 1111 1111", "sk-abcdefghijklmnopqrstuv"])(
    "stops %s",
    (text) => expect(looksLikeSecret(text)).toBe(true)
  );
  it.each(["I forgot my password", "my password is not working", "what is a verification code", "connect microsoft 365", "is my password safe"])(
    "allows %s",
    (text) => expect(looksLikeSecret(text)).toBe(false)
  );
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

  it("takes two people to publish, and withdrawal is immediate", async () => {
    const author = await staff("SUPER_ADMIN");
    const reviewer = await staff("SUPER_ADMIN");
    const agent = await staff("SUPPORT");
    const key = `guide-${uid()}`;

    const created = await author.call("post", "/content", { key, kind: "GUIDE", topic: "connections", ...wording() }).expect(201);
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
    const v2 = await agent.call("post", `/versions/${id}/revise`, wording({ title: "Connect Microsoft 365 mail" })).expect(201);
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
    expect((await search({ query: "microsoft" })).body.data.results).toEqual([]);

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
    expect(rows.map((r) => r.target)).toEqual(["public_alet_content"]);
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
    expect(stuck).toContain("forgot-your-password");
    expect(await top("use my own domain")).toBe("use-your-own-domain");
    expect(await top("my invitation expired")).toBe("accept-an-invitation");
    expect(await top("are you SOC 2 certified")).toBeUndefined();
    expect(await top("how much does it cost")).toBeUndefined();
  });
});

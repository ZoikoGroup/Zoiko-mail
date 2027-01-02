import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/config/prisma.js";
import { withCrossTenant } from "../src/config/tenantScope.js";
import { AppError } from "../src/common/errors/AppError.js";
import { setAssistantModelForTests, type AnswerOptions, type ChatTurn } from "../src/modules/assistant/assistant.model.js";
import { emailHtml, isClean, numberLinks, sketchedEmail } from "../src/modules/assistant/assistant.writing.js";
import { authHeader, loginUser, registerUser } from "./helpers.js";

const app = createApp();

/**
 * Alet's two writing tools in the composer, on its own model: the check
 * (/check-draft) corrects the email the member wrote or says it has no
 * mistakes, and Sketch (/sketch) writes a new one from a description. Nothing
 * is saved, the mailbox's AI switch and the AI policy apply, and only the
 * editor's own HTML is returned. The model is a stand-in here;
 * compose-writing-real.spec.ts asks the real one.
 */

let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

type Call = { system: string; turns: ChatTurn[]; options?: AnswerOptions };
function fakeModel(reply: string | (() => string) = "<p>Refined.</p>", truncated = false) {
  const calls: Call[] = [];
  setAssistantModelForTests({
    async answer(system, turns, options) {
      calls.push({ system, turns, options });
      return { content: typeof reply === "string" ? reply : reply(), truncated, model: "test-model", promptTokens: 21, completionTokens: 9 };
    },
  });
  return calls;
}
afterEach(() => setAssistantModelForTests(null));

async function workspace() {
  const owner = await registerUser(app, { email: `sk-owner-${uid()}@zoiko.test`, tenantName: "Acme Ltd" });
  const user = await registerUser(app, { email: `sk-member-${uid()}@zoiko.test`, displayName: "Mo Member" });
  const added = await request(app).post("/api/v1/membership/members").set(authHeader(owner.accessToken)).send({ email: user.email, role: "MEMBER" }).expect(201);
  const login = await loginUser(app, user.email, user.password, owner.tenantId, user.mfaSecret);
  // The mailbox is made on first use, as when the member opens Mail.
  await request(app).get("/api/v1/mail").set(authHeader(login.accessToken)).expect(200);
  return {
    token: login.accessToken as string,
    email: user.email,
    membershipId: added.body.data.id as string,
    tenantId: owner.tenantId,
    ownerToken: owner.accessToken,
  };
}

const check = (token: string, body: object) => request(app).post("/api/v1/assistant/check-draft").set(authHeader(token)).send(body);
const sketch = (token: string, body: object) => request(app).post("/api/v1/assistant/sketch").set(authHeader(token)).send(body);

const DRAFT =
  "<p>hi rahul,</p><p>i has checked the report yesterday and their are 3 mistake in it.</p>" +
  "<ul><li><p>totals is wrong</p></li><li><p>the date are missing</p></li></ul><p>pls fix it before friday 5pm</p>";

describe("checking a draft", () => {
  it("sends the whole draft to Alet's model, returns the corrected email and saves nothing", async () => {
    const refined = "<p>Hi Rahul,</p><p>I checked the report yesterday, and there are 3 mistakes in it.</p><ul><li><p>The totals are wrong.</p></li></ul>";
    const calls = fakeModel(refined);
    const { token, tenantId } = await workspace();

    const res = await check(token, { draft: DRAFT }).expect(200);
    expect(res.body.data).toEqual({ clean: false, html: refined });

    // Asked once for the correction, and once more to check it.
    expect(calls).toHaveLength(2);
    expect(calls[0]!.system).toContain("You are Alet");
    // One turn, holding every paragraph and list item.
    expect(calls[0]!.turns).toEqual([{ role: "user", content: `<draft>\n${DRAFT}\n</draft>` }]);

    // Not a chat: no conversation appears, and the audit log has the usage only.
    expect(await withCrossTenant(() => prisma.assistantConversation.count({ where: { tenantId } }))).toBe(0);
    const events = await withCrossTenant(() => prisma.auditEvent.findMany({ where: { tenantId, eventType: "ASSISTANT_DRAFT_CHECKED" } }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ targetType: "Mailbox", metadata: { model: "test-model", completionTokens: 18, clean: false, regenerated: false } });
    expect(events[0]!.targetId).toBeTruthy();
    expect(JSON.stringify(events[0])).not.toMatch(/rahul|report|mistake/i);
  });

  it("asks for a different version of the same draft when regenerating", async () => {
    const calls = fakeModel("<p>Another version.</p>");
    const { token } = await workspace();
    await check(token, { draft: "<p>pls call me</p>" }).expect(200);
    await check(token, { draft: "<p>pls call me</p>", previous: "<p>Please call me.</p>" }).expect(200);
    const again = calls[2]!; // after the first correction and its check
    expect(again.turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(again.turns[0]!.content).toContain("pls call me");
    expect(again.turns[1]!.content).toBe("<p>Please call me.</p>");
    expect(again.options!.temperature!).toBeGreaterThan(calls[0]!.options!.temperature!);
  });

  it("gives a long email room to come back whole, and never offers one cut short", async () => {
    const calls = fakeModel("<p>The first half of the ema", true);
    const { token } = await workspace();
    const long = `<p>${"All the details of the project. ".repeat(300)}</p>`;
    const res = await check(token, { draft: long }).expect(422);
    expect(res.body.error.code).toBe("ASSISTANT_DRAFT_TOO_LONG");
    expect(JSON.stringify(res.body)).not.toContain("first half");
    // About 2,400 tokens of text: more than a chat answer may have.
    expect(calls[0]!.options!.maxOutputTokens!).toBeGreaterThan(4_000);
    expect(calls[0]!.options!.timeoutMs!).toBeGreaterThan(30_000);
  });

  it("validates the draft", async () => {
    const calls = fakeModel();
    const { token } = await workspace();
    for (const draft of ["", "   ", "<p></p>", "<p> </p><p><br></p>"]) {
      const res = await check(token, { draft }).expect(400);
      expect(res.body.error.details[0].message).toBe("Write your message first");
    }
    const long = await check(token, { draft: `<p>${"x".repeat(12_001)}</p>` }).expect(400);
    expect(long.body.error.details[0].message).toContain("12,000");
    await check(token, {}).expect(400);
    await check(token, { draft: "<p>hi</p>", mailboxId: "not-a-uuid" }).expect(400);
    expect(calls).toHaveLength(0);
  });

  it("requires a signed-in member and an Idempotency-Key, and checks a retried request once", async () => {
    const calls = fakeModel();
    const { token } = await workspace();
    await request(app).post("/api/v1/assistant/check-draft").send({ draft: "<p>hi</p>" }).expect(401);
    await check(token, { draft: "<p>hi</p>" }).set("x-test-omit-idempotency-key", "1").expect(400);
    const key = `check-retry-${uid()}`;
    const one = await check(token, { draft: "<p>hi</p>" }).set("Idempotency-Key", key).expect(200);
    const two = await check(token, { draft: "<p>hi</p>" }).set("Idempotency-Key", key).expect(200);
    expect(two.headers["idempotent-replay"]).toBe("true");
    expect(two.body.data).toEqual(one.body.data);
    expect(calls).toHaveLength(2); // one check, which asks twice
  });
});

describe("what comes back", () => {
  it("keeps link addresses from the model and puts them back exactly", async () => {
    const address = "https://pay.example.com/invoice?id=81&amp;ref=A-7";
    const calls = fakeModel('<p>Please pay <a id="1">the invoice</a> or write to <a id="2">accounts@example.com</a>.</p>');
    const { token } = await workspace();
    const res = await check(token, {
      draft:
        `<p>pls pay <a target="_blank" rel="noopener noreferrer nofollow" href="${address}">invoice</a> or ` +
        `write <a target="_blank" href="mailto:accounts@example.com">accounts@example.com</a></p>`,
    }).expect(200);
    expect(calls[0]!.turns[0]!.content).toContain('<a id="1">invoice</a>');
    expect(calls[0]!.turns[0]!.content).not.toContain("pay.example.com");
    expect(res.body.data.html).toBe(
      `<p>Please pay <a href="${address}">the invoice</a> or write to <a href="mailto:accounts@example.com">accounts@example.com</a>.</p>`
    );
  });

  it("numbers one address once, also in the version being replaced", () => {
    const links: string[] = [];
    expect(numberLinks('<a href="https://a.test">x</a> <a href="https://b.test">y</a> <a class="z" href="https://a.test">z</a>', links)).toBe(
      '<a id="1">x</a> <a id="2">y</a> <a id="1">z</a>'
    );
    expect(numberLinks('<a href="https://b.test">y</a>', links)).toBe('<a id="2">y</a>');
    expect(links).toEqual(["https://a.test", "https://b.test"]);
  });

  it("lets only the editor's own tags through, without attributes", () => {
    const links = ["https://a.test"];
    const result = (answer: string) => emailHtml(answer, links);
    expect(result('<p onclick="x()" class="a">Hi <img src=x onerror=alert(1)>there</p><script>alert(1)</script>')).toBe("<p>Hi there</p>");
    expect(result('<div><p><span style="color:red">Red</span> <STRONG id="q">bold</STRONG></p></div>')).toBe("<p>Red <strong>bold</strong></p>");
    expect(result("<p>5 < 6 and 7 > 6</p>")).toBe("<p>5 &lt; 6 and 7 &gt; 6</p>");
    expect(result('<ol start="3" onclick="x"><li>c</li></ol>')).toBe('<ol start="3"><li>c</li></ol>');
    // Links the draft never had keep their words only, wherever they point.
    expect(result('<p><a href="https://evil.test">click</a> <a href="javascript:alert(1)">me</a> <a id="9">now</a></p>')).toBe("<p>click me now</p>");
    // A link left open stops at the end of its paragraph.
    expect(result('<p>See <a id="1">this</p><p>Next</p>')).toBe('<p>See <a href="https://a.test">this</a></p><p>Next</p>');
    expect(result('<p>See <a id="1">this <a id="1">twice</a></p>')).toBe('<p>See <a href="https://a.test">this </a><a href="https://a.test">twice</a></p>');
  });

  it("takes an answer in a code fence, with the draft's own markers or in plain text", () => {
    expect(emailHtml("```html\n<p>Hello.</p>\n```", [])).toBe("<p>Hello.</p>");
    expect(emailHtml("<draft>\n<p>Hello.</p>\n</draft>", []).trim()).toBe("<p>Hello.</p>");
    expect(emailHtml("Hello Sam,\n\nThe report is ready.\nIt is attached.\n\nThanks", [])).toBe(
      "<p>Hello Sam,</p><p>The report is ready.<br>It is attached.</p><p>Thanks</p>"
    );
    for (const nothing of ["", "  ", "<p></p>", "<p>&nbsp;</p>", "<script>x</script>"]) expect(emailHtml(nothing, [])).toBe("");
  });

  it("reports an empty answer instead of offering an empty email", async () => {
    fakeModel("<p></p>");
    const { token } = await workspace();
    const res = await check(token, { draft: "<p>hello</p>" }).expect(502);
    expect(res.body.error.code).toBe("ASSISTANT_UNAVAILABLE");
  });
});

describe("when Alet may not or cannot answer", () => {
  it("follows the AI policy, and the mailbox's own AI switch", async () => {
    const calls = fakeModel();
    const { token, tenantId, email } = await workspace();
    const setRules = (conditions: object[]) =>
      withCrossTenant(() =>
        prisma.tenantPolicy.updateMany({ where: { tenantId, type: "AI", status: "ACTIVE" }, data: { rules: { defaultEffect: "ALLOW", conditions } } })
      );

    // A policy can name this use of AI on its own.
    await setRules([{ field: "actionType", operator: "EQUALS", value: "ASSISTANT_DRAFT_CHECK", effect: "DENY" }]);
    const denied = await check(token, { draft: "<p>hello</p>" }).expect(403);
    expect(denied.body.error).toMatchObject({ code: "ASSISTANT_POLICY_DENIED", message: expect.stringContaining("check") });
    await request(app).post("/api/v1/assistant/messages").set(authHeader(token)).send({ content: "hello" }).expect(200);
    expect(calls).toHaveLength(1); // the chat's, which that policy allows

    await setRules([]);
    const off = await withCrossTenant(() => prisma.mailbox.updateMany({ where: { tenantId, address: email }, data: { aiEnabled: false } }));
    expect(off.count).toBe(1);
    const refused = await check(token, { draft: "<p>hello</p>" }).expect(403);
    expect(refused.body.error).toMatchObject({ code: "ASSISTANT_MAILBOX_AI_DISABLED", message: expect.stringContaining("check") });
    expect(calls).toHaveLength(1);
  });

  it("goes by the shared inbox's AI switch when writing as one, and only for those who may send as it", async () => {
    const calls = fakeModel();
    const { token, ownerToken, tenantId, membershipId, email } = await workspace();
    const shared = await request(app).post("/api/v1/mail/admin/shared-mailboxes").set(authHeader(ownerToken))
      .send({ address: `help-${uid()}@acme.test`, type: "SHARED" }).expect(201);
    const mailboxId = shared.body.data.id as string;
    const body = { draft: "<p>hello</p>", mailboxId };

    await check(token, body).expect(404); // not theirs, and not told it exists
    await request(app).post(`/api/v1/mail/admin/shared-mailboxes/${mailboxId}/assignees`).set(authHeader(ownerToken))
      .send({ membershipId, canRead: true, canSend: true }).expect((r) => expect(r.status).toBeLessThan(300));

    // Their own mailbox's switch does not decide for the shared one.
    await withCrossTenant(() => prisma.mailbox.updateMany({ where: { tenantId, address: email }, data: { aiEnabled: false } }));
    await check(token, body).expect(200);
    await check(token, { draft: "<p>hello</p>" }).expect(403);
    await withCrossTenant(() => prisma.mailbox.update({ where: { id: mailboxId }, data: { aiEnabled: false } }));
    expect((await check(token, body).expect(403)).body.error.code).toBe("ASSISTANT_MAILBOX_AI_DISABLED");
    expect(calls).toHaveLength(2); // the one check that was allowed
  });

  it("passes on why the model could not answer, and says when none is set up", async () => {
    setAssistantModelForTests({
      async answer() {
        throw new AppError("The AI assistant is busy right now. Wait a moment and try again.", 503, "ASSISTANT_UNAVAILABLE");
      },
    });
    const { token } = await workspace();
    expect((await check(token, { draft: "<p>hello</p>" }).expect(503)).body.error.message).toContain("busy");

    setAssistantModelForTests(null); // the real client; tests run with AI_PROVIDER=mock
    const res = await check(token, { draft: "<p>hello</p>" }).expect(503);
    expect(res.body.error.code).toBe("ASSISTANT_NOT_CONFIGURED");
    expect(JSON.stringify(res.body)).not.toMatch(/sk-|OPENAI_API_KEY/);
  });

  it("shares one per-minute budget with the chat", async () => {
    const calls = fakeModel();
    const { token } = await workspace();
    for (let i = 0; i < env.ASSISTANT_RATE_LIMIT_PER_MINUTE; i++) await check(token, { draft: "<p>hello</p>" }).expect(200);
    const spent = calls.length;
    await check(token, { draft: "<p>hello</p>" }).expect(429);
    await request(app).post("/api/v1/assistant/messages").set(authHeader(token)).send({ content: "hello" }).expect(429);
    expect(calls).toHaveLength(spent);
  });
});

describe("checking an email with no mistakes", () => {
  it("says so, and offers nothing to apply", async () => {
    const { token } = await workspace();
    const draft = "<p>Hi Sam,</p><p>It\'s <strong>ready</strong>.</p>";
    for (const answer of ["NO_ERRORS", "NO_ERRORS.", "<p>NO_ERRORS</p>", draft, "<p>Hi Sam,</p>\n<p>It\u2019s ready.</p>"]) {
      fakeModel(answer);
      expect((await check(token, { draft }).expect(200)).body.data).toEqual({ clean: true });
    }
  });

  it("does not call a contraction written out a mistake", () => {
    expect(isClean("<p>We cannot pay, and I am sorry.</p>", "<p>We can't pay, and I\u2019m sorry.</p>", "<p>We cannot pay, and I am sorry.</p>")).toBe(true);
  });

  it("counts a missing space, a lost comma or a capital letter as a mistake", () => {
    for (const [draft, corrected] of [
      ["<p>Goodmorning Sam.</p>", "<p>Good morning Sam.</p>"],
      ["<p>Hi Sam I agree.</p>", "<p>Hi Sam, I agree.</p>"],
      ["<p>hi Sam.</p>", "<p>Hi Sam.</p>"],
    ] as const) expect(isClean(corrected, draft, corrected)).toBe(false);
  });
});

describe("checking the correction", () => {
  it("looks a second time and offers the better version, or the first when the second look fails", async () => {
    const { token } = await workspace();
    const replies = ["<p>I have received it yesterday.</p>", "<p>I received it yesterday.</p>"];
    const calls = fakeModel(() => replies.shift()!);
    const res = await check(token, { draft: "<p>i has recieved it yesterday</p>" }).expect(200);
    expect(res.body.data).toEqual({ clean: false, html: "<p>I received it yesterday.</p>" });
    expect(calls[1]!.turns).toEqual([{ role: "user", content: "<draft>\n<p>I have received it yesterday.</p>\n</draft>" }]);

    for (const second of ["NO_ERRORS", ""]) {
      const answers = ["<p>First.</p>", second];
      fakeModel(() => {
        const next = answers.shift()!;
        if (!next) throw new AppError("busy", 503, "ASSISTANT_UNAVAILABLE");
        return next;
      });
      expect((await check(token, { draft: "<p>frist</p>" }).expect(200)).body.data).toEqual({ clean: false, html: "<p>First.</p>" });
    }
  });
});

describe("Sketch", () => {
  const PROMPT = "Write a professional email requesting two days of leave";
  const ANSWER = "Subject: Request for Two Days of Leave\n<p>Dear Manager,</p><p>I would like to request two days of leave.</p><p>Best regards,<br>Mo Member</p>";

  it("asks for the described email, signed by the member, and returns its subject and body", async () => {
    const calls = fakeModel(ANSWER);
    const { token, tenantId } = await workspace();
    const res = await sketch(token, { prompt: PROMPT }).expect(200);
    expect(res.body.data).toEqual({
      subject: "Request for Two Days of Leave",
      html: "<p>Dear Manager,</p><p>I would like to request two days of leave.</p><p>Best regards,<br>Mo Member</p>",
    });
    // An instruction to write, not a draft to correct.
    expect(calls[0]!.system).toContain("which writes emails");
    expect(calls[0]!.system).toContain("not text to correct or reword");
    expect(calls[0]!.turns).toHaveLength(1);
    expect(calls[0]!.turns[0]!.content).toContain(`The member's name: Mo Member\n\nWrite this email:\n${PROMPT}\n\n(Use only facts`);

    expect(await withCrossTenant(() => prisma.assistantConversation.count({ where: { tenantId } }))).toBe(0);
    const events = await withCrossTenant(() => prisma.auditEvent.findMany({ where: { tenantId, eventType: "ASSISTANT_DRAFT_SKETCHED" } }));
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).not.toMatch(/leave/i);
  });

  it("writes a different one when regenerating", async () => {
    const calls = fakeModel(ANSWER);
    const { token } = await workspace();
    await sketch(token, { prompt: PROMPT, previous: { subject: "Leave", html: "<p>Hello</p>" } }).expect(200);
    expect(calls[0]!.turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(calls[0]!.turns[1]!.content).toBe("Subject: Leave\n<p>Hello</p>");
  });

  it("reads the subject however the model sets it out", () => {
    const email = { subject: "Leave request", html: "<p>Hello</p>" };
    for (const answer of [
      "Subject: Leave request\n<p>Hello</p>",
      "```html\nSubject: Leave request\n\n<p>Hello</p>\n```",
      "**Subject:** Leave request\n<p>Hello</p>",
      "<p>Subject: Leave request</p><p>Hello</p>",
      "<p><strong>Subject:</strong> Leave request</p>\n<p>Hello</p>",
      "Subject: Leave request<br><p>Hello</p>",
      "Subject: Leave request\n<p onclick=\"x()\">Hello</p><script>alert(1)</script>",
    ]) expect(sketchedEmail(answer), answer).toEqual(email);
    for (const answer of ["<p>Hello</p>", "Subject: Leave request", "Subject: \n<p>Hello</p>"]) expect(sketchedEmail(answer), answer).toBeNull();
  });

  it("never offers half an email, or an answer that is not one", async () => {
    const { token } = await workspace();
    fakeModel(ANSWER, true);
    expect((await sketch(token, { prompt: PROMPT }).expect(422)).body.error.code).toBe("ASSISTANT_DRAFT_TOO_LONG");
    fakeModel("I can't do that.");
    expect((await sketch(token, { prompt: PROMPT }).expect(502)).body.error.code).toBe("ASSISTANT_UNAVAILABLE");
  });

  it("needs a description and a sign-in, and follows its own AI policy", async () => {
    const calls = fakeModel(ANSWER);
    const { token, tenantId } = await workspace();
    expect((await sketch(token, { prompt: "  " }).expect(400)).body.error.details[0].message).toBe("Describe the email you want");
    await sketch(token, { prompt: "x".repeat(2_001) }).expect(400);
    await request(app).post("/api/v1/assistant/sketch").send({ prompt: PROMPT }).expect(401);
    await withCrossTenant(() =>
      prisma.tenantPolicy.updateMany({
        where: { tenantId, type: "AI", status: "ACTIVE" },
        data: { rules: { defaultEffect: "ALLOW", conditions: [{ field: "actionType", operator: "EQUALS", value: "ASSISTANT_DRAFT_SKETCH", effect: "DENY" }] } },
      })
    );
    expect((await sketch(token, { prompt: PROMPT }).expect(403)).body.error.code).toBe("ASSISTANT_POLICY_DENIED");
    expect(calls).toHaveLength(0);
    // The check is another use of AI, which this policy allows.
    await check(token, { draft: "<p>hello</p>" }).expect(200);
  });
});

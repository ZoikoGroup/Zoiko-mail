import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { sseManager } from "../src/common/sse/sse.manager.js";
import { authHeader, loginUser, registerUser } from "./helpers.js";

const app = createApp();
type Person = { accessToken: string; email: string; userId: string; membershipId: string };

/** Read receipts between colleagues: the sender, and only the sender, sees them. */
describe("read receipts", () => {
  let tenantId: string;
  let owner: Person;
  let priya: Person;
  let sam: Person;

  async function colleague(name: string): Promise<Person> {
    const user = await registerUser(app, { email: `${name}-rr@zoiko.test`, displayName: name });
    const added = await request(app).post("/api/v1/membership/members").set(authHeader(owner.accessToken))
      .send({ email: user.email, role: "MEMBER" }).expect(201);
    const login = await loginUser(app, user.email, user.password, tenantId);
    return { accessToken: login.accessToken as string, email: user.email, userId: user.userId, membershipId: added.body.data.id };
  }
  const turn = (readReceipts: boolean) =>
    request(app).patch("/api/v1/tenants/settings/general").set(authHeader(owner.accessToken)).send({ readReceipts }).expect(200);
  async function send(from: Person, recipients: { to: string[]; cc?: string[]; bcc?: string[] }) {
    const draft = await request(app).post("/api/v1/mail/drafts").set(authHeader(from.accessToken))
      .send({ subject: "Plan", recipients }).expect(201);
    await request(app).post(`/api/v1/mail/drafts/${draft.body.data.id}/send`).set(authHeader(from.accessToken)).expect(200);
    return draft.body.data.id as string;
  }
  const mark = (who: Person, id: string, isRead: boolean) =>
    request(app).patch(`/api/v1/mail/${id}`).set(authHeader(who.accessToken)).send({ isRead }).expect(200);
  const receipts = (who: Person, id: string) =>
    request(app).get(`/api/v1/mail/${id}/read-receipts`).set(authHeader(who.accessToken));
  const readersOf = async (who: Person, id: string) =>
    Object.fromEntries((await receipts(who, id).expect(200)).body.data.readers
      .map((r: { email: string; readAt: string | null }) => [r.email, r.readAt]));

  beforeEach(async () => {
    const user = await registerUser(app, { email: "owner-rr@zoiko.test" });
    owner = user;
    tenantId = user.tenantId;
    const policy = await request(app).post("/api/v1/policies").set(authHeader(owner.accessToken))
      .send({ type: "SENDING", name: "Allow", rules: { defaultEffect: "ALLOW", conditions: [] } }).expect(201);
    await request(app).post(`/api/v1/policies/${policy.body.data.id}/activate`).set(authHeader(owner.accessToken)).expect(200);
    priya = await colleague("priya");
    sam = await colleague("sam");
  });

  it("is off by default, and records nothing while off", async () => {
    const id = await send(owner, { to: [priya.email] });
    await mark(priya, id, true);
    expect((await receipts(owner, id).expect(200)).body.data).toEqual({ enabled: false, readers: [] });
    expect(await prisma.mailboxMessage.count({ where: { tenantId, firstReadAt: { not: null } } })).toBe(0);

    // Turned on later, a message read before that gets no made-up time.
    await turn(true);
    await request(app).patch("/api/v1/mail/bulk").set(authHeader(priya.accessToken))
      .send({ messageIds: [id], action: "MARK_READ" }).expect(200);
    expect(await readersOf(owner, id)).toEqual({ [priya.email]: null });
  });

  it("keeps the first time each colleague read it, and tells the sender live", async () => {
    await turn(true);
    const id = await send(owner, { to: [priya.email, owner.email, "outside@example.test"], bcc: [sam.email] });
    expect(await readersOf(owner, id)).toEqual({ [priya.email]: null, [sam.email]: null });

    const live = vi.spyOn(sseManager, "sendToUser");
    await mark(priya, id, true);
    expect(live.mock.calls.filter(([, event]) => event.type === "MAIL_READ")).toEqual([
      [owner.userId, expect.objectContaining({ tenantId, payload: { messageId: id } })],
    ]);
    const first = (await readersOf(owner, id))[priya.email];
    expect(Math.abs(new Date(first).getTime() - Date.now())).toBeLessThan(60_000);

    await mark(priya, id, false);
    await mark(priya, id, true);
    expect(live.mock.calls.filter(([, event]) => event.type === "MAIL_READ")).toHaveLength(1);
    live.mockRestore();
    expect(await readersOf(owner, id)).toEqual({ [priya.email]: first, [sam.email]: null });

    const sent = await request(app).get("/api/v1/mail?folder=SENT").set(authHeader(owner.accessToken)).expect(200);
    expect(sent.body.data.items[0].readReceipt).toEqual({ colleagues: 2, read: 1, lastReadAt: first });

    await request(app).patch("/api/v1/mail/bulk").set(authHeader(sam.accessToken))
      .send({ messageIds: [id], action: "MARK_READ" }).expect(200);
    expect((await readersOf(owner, id))[sam.email]).not.toBeNull();

    // Off again: what was recorded is no longer shown.
    await turn(false);
    expect((await receipts(owner, id).expect(200)).body.data).toEqual({ enabled: false, readers: [] });
    const hidden = await request(app).get("/api/v1/mail?folder=SENT").set(authHeader(owner.accessToken)).expect(200);
    expect(hidden.body.data.items[0].readReceipt).toBeNull();
  });

  it("shows nobody but the sender who read it, an Owner included", async () => {
    await turn(true);
    // Opened once, so the owner's mailbox belongs to the Owner console.
    await request(app).get("/api/v1/mail/mailbox").set(authHeader(owner.accessToken)).expect(200);
    const id = await send(priya, { to: [sam.email, owner.email] });
    await mark(sam, id, true);
    await receipts(sam, id).expect(404);
    await receipts(owner, id).expect(404);
    const seen = await request(app).get(`/api/v1/mail/${id}`).set(authHeader(owner.accessToken)).expect(200);
    expect(seen.body.data.firstReadAt).toBeNull();
    expect(JSON.stringify(seen.body.data.message)).not.toMatch(/readAt|readReceipt/i);
    // Members are told that senders can see this.
    const mailbox = await request(app).get("/api/v1/mail/mailbox").set(authHeader(sam.accessToken)).expect(200);
    expect(mailbox.body.data.readReceipts).toBe(true);
  });

  it("never reports colleagues reading mail that came from outside", async () => {
    await turn(true);
    // How inbound mail is stored: one row, with one of its recipients as author.
    const box = async (who: Person) => {
      await request(app).get("/api/v1/mail/mailbox").set(authHeader(who.accessToken)).expect(200);
      return (await prisma.mailbox.findUniqueOrThrow({ where: { membershipId: who.membershipId } })).id;
    };
    const mailboxes = [await box(priya), await box(sam)];
    const message = await prisma.emailMessage.create({
      data: {
        tenantId, authorUserId: priya.userId, subject: "From outside", status: "RECEIVED", fromAddress: "client@example.test",
        recipients: { create: [priya, sam].map((p) => ({ tenantId, email: p.email, type: "TO" as const, recipientMembershipId: p.membershipId })) },
        mailboxItems: { create: mailboxes.map((mailboxId) => ({ tenantId, mailboxId, folder: "INBOX" as const })) },
      },
    });
    await mark(sam, message.id, true);
    expect(await prisma.mailboxMessage.count({ where: { messageId: message.id, firstReadAt: { not: null } } })).toBe(0);
    await receipts(priya, message.id).expect(404);
  });
});

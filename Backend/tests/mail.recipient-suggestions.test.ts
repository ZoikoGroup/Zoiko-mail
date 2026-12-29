import request from "supertest";
import { describe, expect, it } from "vitest";
import type { MailFolder, SpamStatus } from "@prisma/client";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { authHeader, loginUser, registerUser } from "./helpers.js";

/**
 * To/Cc/Bcc autocomplete (GET /mail/recipient-suggestions): addresses from
 * the signed-in person's own sent and received mail, and nothing else.
 *
 * Most of the history here is real mail sent through the API between
 * colleagues. Mail from outside, and the folders and verdicts that are hard
 * to reach through the API (Spam, quarantine), are written straight into the
 * tables in the shape the inbound pipeline stores them.
 */

const app = createApp();
let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

type Person = { email: string; token: string; tenantId: string; userId: string };

async function workspace(ownerName = "Olive Owner") {
  const reg = await registerUser(app, { email: `rs-owner-${uid()}@zoiko.test`, displayName: ownerName });
  const owner: Person = { email: reg.email, token: reg.accessToken, tenantId: reg.tenantId, userId: reg.userId };
  const join = async (name = "Mo Member"): Promise<Person> => {
    const user = await registerUser(app, { email: `rs-member-${uid()}@zoiko.test`, displayName: name });
    await request(app).post("/api/v1/membership/members").set(authHeader(owner.token)).send({ email: user.email, role: "MEMBER" }).expect(201);
    const login = await loginUser(app, user.email, user.password, owner.tenantId, user.mfaSecret);
    return { email: user.email, token: login.accessToken as string, tenantId: owner.tenantId, userId: user.userId };
  };
  return { owner, join };
}

const suggest = (p: Person, q: string, limit?: number) =>
  request(app)
    .get("/api/v1/mail/recipient-suggestions")
    .query(limit === undefined ? { q } : { q, limit })
    .set(authHeader(p.token));

const emails = async (p: Person, q: string) =>
  ((await suggest(p, q).expect(200)).body.data as Array<{ email: string }>).map((s) => s.email);

async function send(from: Person, recipients: { to: string[]; cc?: string[]; bcc?: string[] }, subject = `Note ${uid()}`) {
  const draft = await request(app).post("/api/v1/mail/drafts").set(authHeader(from.token))
    .send({ subject, textBody: "Hello", recipients }).expect(201);
  await request(app).post(`/api/v1/mail/drafts/${draft.body.data.id}/send`).set(authHeader(from.token)).expect(200);
  return draft.body.data.id as string;
}

/** The person's own mailbox in the workspace, created the way the app creates it on first use. */
async function mailboxOf(p: Person) {
  const { address } = (await request(app).get("/api/v1/mail/mailbox").set(authHeader(p.token)).expect(200)).body.data;
  return prisma.mailbox.findFirstOrThrow({ where: { tenantId: p.tenantId, address } });
}

/** Mail from outside, stored as the inbound pipeline stores it: authored by the mailbox's owner, RECEIVED. */
async function receive(
  p: Person,
  input: { from: string; fromName?: string; cc?: string[]; folder?: MailFolder; spamStatus?: SpamStatus; quarantined?: boolean; malware?: boolean; at?: Date }
) {
  const mailbox = await mailboxOf(p);
  await prisma.emailMessage.create({
    data: {
      tenantId: p.tenantId,
      authorUserId: p.userId,
      subject: "From outside",
      status: "RECEIVED",
      sentAt: input.at ?? new Date(),
      fromAddress: input.from,
      fromName: input.fromName ?? null,
      spamStatus: input.spamStatus ?? "UNKNOWN",
      quarantinedAt: input.quarantined ? new Date() : null,
      malwareStatus: input.malware ? "DETECTED" : "UNKNOWN",
      recipients: {
        create: [
          { tenantId: p.tenantId, email: mailbox.address, type: "TO" },
          ...(input.cc ?? []).map((email) => ({ tenantId: p.tenantId, email, type: "CC" as const })),
        ],
      },
      mailboxItems: { create: [{ tenantId: p.tenantId, mailboxId: mailbox.id, folder: input.folder ?? "INBOX" }] },
    },
  });
}

/** Mail the person sent to outside addresses, as it sits in their Sent folder. */
async function sentRecord(p: Person, to: string[], at = new Date()) {
  const mailbox = await mailboxOf(p);
  await prisma.emailMessage.create({
    data: {
      tenantId: p.tenantId,
      authorUserId: p.userId,
      subject: "To outside",
      status: "SENT",
      sentAt: at,
      fromAddress: mailbox.address,
      recipients: { create: to.map((email) => ({ tenantId: p.tenantId, email, type: "TO" as const })) },
      mailboxItems: { create: [{ tenantId: p.tenantId, mailboxId: mailbox.id, folder: "SENT" }] },
    },
  });
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe("who gets suggestions", () => {
  it("suggests nothing to an account with no mail, even in a workspace with colleagues and shared contacts", async () => {
    const { owner, join } = await workspace();
    const colleague = await join("Priya Shah");
    await request(app).post("/api/v1/contacts").set(authHeader(owner.token))
      .send({ email: "vendor@shared.example", firstName: "Vera", visibility: "SHARED" }).expect(201);
    await send(owner, { to: ["client@outside.example"] });

    for (const q of ["a", "e", "vendor", "priya", "client", "zoiko", "@"]) {
      expect(await emails(colleague, q)).toEqual([]);
    }
    // Asking is a read: it does not create the mailbox of someone who never used mail.
    const fresh = await join("New Person");
    expect(await emails(fresh, "o")).toEqual([]);
    const freshMembership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: owner.tenantId, userId: fresh.userId } });
    expect(await prisma.mailbox.count({ where: { membershipId: freshMembership.id } })).toBe(0);
  });

  it("suggests the people one has written to and heard from, each once however it was cased", async () => {
    const { owner, join } = await workspace();
    const colleague = await join("Priya Shah");
    await send(owner, { to: [colleague.email, "Client@Outside.example"], cc: ["partner@outside.example"] });
    await send(owner, { to: ["client@outside.example"] });

    const fromOwner = (await suggest(owner, "outside").expect(200)).body.data;
    expect(fromOwner.map((s: { email: string }) => s.email)).toEqual(["client@outside.example", "partner@outside.example"]);
    expect(fromOwner[0]).toMatchObject({ timesWritten: 2, timesSeen: 2 });
    expect(await emails(owner, colleague.email)).toEqual([colleague.email]);

    // The colleague received it: the sender, and everyone it was openly addressed to.
    expect(await emails(colleague, owner.email)).toEqual([owner.email]);
    expect(await emails(colleague, "outside")).toEqual(["client@outside.example", "partner@outside.example"]);
    // Nobody is offered their own address.
    expect(await emails(colleague, colleague.email)).toEqual([]);
    expect(await emails(owner, owner.email)).toEqual([]);
  });
});

describe("privacy", () => {
  it("never reveals a Bcc list to anyone but the person who wrote it", async () => {
    const { owner, join } = await workspace();
    const to = await join("Tom To");
    const hidden = await join("Bea Bcc");
    await send(owner, { to: [to.email], bcc: [hidden.email, "secret@outside.example"] });

    expect(await emails(to, "secret")).toEqual([]);
    expect(await emails(to, hidden.email)).toEqual([]);
    // Nor through Other Contacts, which reads the same history.
    const other = (await request(app).get("/api/v1/contacts/other").set(authHeader(to.token)).expect(200)).body.data;
    expect(other.map((c: { email: string }) => c.email)).not.toContain("secret@outside.example");

    // The Bcc recipient sees the sender and the open recipient, not the rest of the Bcc list.
    expect(await emails(hidden, "secret")).toEqual([]);
    expect(await emails(hidden, to.email)).toEqual([to.email]);

    // The author can of course reuse their own Bcc list.
    expect(await emails(owner, "secret")).toEqual(["secret@outside.example"]);
    expect(await emails(owner, hidden.email)).toEqual([hidden.email]);
  });

  it("keeps to the caller's own mailbox: not a colleague's, not another workspace's", async () => {
    // Everyone here has mail of their own, so each question is answered from
    // a real mailbox rather than the empty answer for someone with none.
    const first = await workspace();
    const colleague = await first.join();
    await sentRecord(first.owner, ["only-mine@outside.example"]);
    await sentRecord(colleague, ["colleague-only@outside.example"]);
    expect(await emails(first.owner, "only")).toEqual(["only-mine@outside.example"]);
    expect(await emails(colleague, "only")).toEqual(["colleague-only@outside.example"]);
    expect(await emails(first.owner, "outside")).toEqual(["only-mine@outside.example"]);
    expect(await emails(colleague, "outside")).toEqual(["colleague-only@outside.example"]);

    const second = await workspace();
    await sentRecord(second.owner, ["theirs@outside.example"]);
    expect(await emails(second.owner, "outside")).toEqual(["theirs@outside.example"]);
    expect(await emails(first.owner, "theirs")).toEqual([]);
  });

  it("never offers the caller their own connected Gmail or Microsoft 365 address", async () => {
    const { owner } = await workspace();
    await prisma.connectedAccount.create({
      data: { tenantId: owner.tenantId, userId: owner.userId, provider: "GMAIL", providerAccountId: `acct-${uid()}`, email: "Me.Personal@gmail.example" },
    });
    // Imported mail carries the connected address on every message.
    await receive(owner, { from: "friend@gmail.example", cc: ["me.personal@gmail.example"] });
    await receive(owner, { from: "other@gmail.example", cc: ["me.personal@gmail.example"] });
    expect((await emails(owner, "gmail")).sort()).toEqual(["friend@gmail.example", "other@gmail.example"]);
  });

  it("does not offer the workspace's shared contacts or directory — names only find people already in one's mail", async () => {
    const { owner, join } = await workspace();
    const colleague = await join("Vera Vendor");
    await request(app).post("/api/v1/contacts").set(authHeader(colleague.token))
      .send({ email: "vendor@shared.example", visibility: "SHARED" }).expect(201);
    await sentRecord(owner, ["someone@else.example"]);
    expect(await emails(owner, "vendor")).toEqual([]);
    expect(await emails(owner, "vera")).toEqual([]);
  });

  it("refuses a caller who isn't signed in", async () => {
    await request(app).get("/api/v1/mail/recipient-suggestions?q=a").expect(401);
  });
});

describe("what counts as history", () => {
  it("reads Inbox, Sent and Archive — not drafts, Trash, Spam, quarantine or machine senders", async () => {
    const { owner } = await workspace();
    await receive(owner, { from: "kept@archive.example", folder: "ARCHIVE" });
    await receive(owner, { from: "trashed@bin.example", folder: "TRASH" });
    await receive(owner, { from: "spammer@junk.example", folder: "SPAM" });
    await receive(owner, { from: "held@junk.example", quarantined: true, folder: "QUARANTINE" });
    // Released into the Inbox, a phishing or malware verdict still keeps the sender out.
    await receive(owner, { from: "phish@junk.example", spamStatus: "PHISHING", quarantined: true });
    await receive(owner, { from: "virus@junk.example", malware: true, quarantined: true });
    // Marked "Not spam" and moved back to the Inbox: the person decided, so it counts.
    await receive(owner, { from: "rescued@client.example", spamStatus: "SPAM", quarantined: true });
    for (const machine of ["no-reply@service.example", "noreply@service.example", "MAILER-DAEMON@relay.example", "bounces+8812@list.example", "postmaster@relay.example"]) {
      await receive(owner, { from: machine });
    }
    await receive(owner, { from: "not-an-address" });
    await request(app).post("/api/v1/mail/drafts").set(authHeader(owner.token))
      .send({ subject: "Unsent", textBody: "x", recipients: { to: ["unsent@draft.example"] } }).expect(201);

    expect((await emails(owner, "example")).sort()).toEqual(["kept@archive.example", "rescued@client.example"]);
    for (const q of ["trashed", "spammer", "phish", "virus", "held", "reply", "daemon", "bounces", "postmaster", "unsent", "not-an"]) {
      expect(await emails(owner, q)).toEqual([]);
    }
  });

  it("puts matches at the start of an address or name first, then the people written to most, then the most recent", async () => {
    const { owner } = await workspace();
    await sentRecord(owner, ["joanna@south.example"]);
    await sentRecord(owner, ["joanna@south.example"]);
    await sentRecord(owner, ["joanna@south.example"]);
    await sentRecord(owner, ["andrew@east.example"]);
    await receive(owner, { from: "anna@north.example", at: daysAgo(2) });
    await receive(owner, { from: "q9@west.example", fromName: "Mary Ann Smith", at: daysAgo(1) });

    const ranked = (await suggest(owner, "an").expect(200)).body.data;
    expect(ranked.map((s: { email: string }) => s.email)).toEqual([
      "andrew@east.example", // starts with "an", written to
      "q9@west.example", // a word of the name starts with "an", newer
      "anna@north.example",
      "joanna@south.example", // written to most, but "an" is in the middle
    ]);
    expect(ranked[1]).toMatchObject({ name: "Mary Ann Smith", timesWritten: 0 });
    expect(ranked[3]).toMatchObject({ timesWritten: 3 });

    // A domain counts as a start too, and the limit is honoured.
    expect(await emails(owner, "south")).toEqual(["joanna@south.example"]);
    expect((await suggest(owner, "example", 2).expect(200)).body.data).toHaveLength(2);
  });

  it("does not count co-recipients of received mail as people the caller wrote to", async () => {
    const { owner } = await workspace();
    await receive(owner, { from: "boss@corp.example", cc: ["peer@corp.example"] });
    const [peer] = (await suggest(owner, "peer").expect(200)).body.data;
    expect(peer).toMatchObject({ email: "peer@corp.example", timesSeen: 1, timesWritten: 0 });
  });

  it("names an address the way the caller knows it: their contact, then the name it wrote under, then the directory", async () => {
    const { owner, join } = await workspace();
    const colleague = await join("Priya Shah");
    await receive(owner, { from: "sam@outside.example", fromName: "Samuel S." });
    await send(owner, { to: [colleague.email] });
    expect((await suggest(owner, "sam").expect(200)).body.data[0].name).toBe("Samuel S.");
    expect((await suggest(owner, colleague.email).expect(200)).body.data[0].name).toBe("Priya Shah");

    await request(app).post("/api/v1/contacts").set(authHeader(owner.token))
      .send({ email: "sam@outside.example", firstName: "Sam", lastName: "Stone" }).expect(201);
    expect((await suggest(owner, "sam").expect(200)).body.data[0].name).toBe("Sam Stone");
    // Found by a name it is known under — the one it sent mail under, or the
    // one the caller saved — not only by its address.
    expect(await emails(owner, "samuel")).toEqual(["sam@outside.example"]);
    expect(await emails(owner, "stone")).toEqual(["sam@outside.example"]);
    // A colleague's saved name for the same address is theirs, not the caller's.
    await request(app).post("/api/v1/contacts").set(authHeader(colleague.token))
      .send({ email: "sam@outside.example", firstName: "Zebedee" }).expect(201);
    expect(await emails(owner, "zebedee")).toEqual([]);
  });

  it("finds a colleague by the name the directory shows, but only one already in the caller's mail", async () => {
    const { owner, join } = await workspace();
    const written = await join("Priya Sharma");
    await join("Priyanka Never-Mailed");
    await send(owner, { to: [written.email] });
    const [found, ...rest] = (await suggest(owner, "priya").expect(200)).body.data;
    expect(found).toMatchObject({ email: written.email, name: "Priya Sharma" });
    expect(rest).toEqual([]);
    expect(await emails(owner, "sharma")).toEqual([written.email]);
  });

  it("matches what was typed literally, and validates the query", async () => {
    const { owner } = await workspace();
    await sentRecord(owner, ["a_b@under.example", "a.b@dot.example", "pct@100.example"]);
    expect(await emails(owner, "_")).toEqual(["a_b@under.example"]);
    expect(await emails(owner, "%")).toEqual([]);
    expect(await emails(owner, "\\")).toEqual([]);
    expect(await emails(owner, "  A_B  ")).toEqual(["a_b@under.example"]);

    await suggest(owner, "").expect(400);
    await suggest(owner, "   ").expect(400);
    await suggest(owner, "x".repeat(101)).expect(400);
    await suggest(owner, "a", 0).expect(400);
    await suggest(owner, "a", 21).expect(400);
    // A NUL (which Postgres refuses in text) and other control characters
    // are dropped, not passed on to fail as a server error.
    expect(await emails(owner, "a_b\u0000")).toEqual(["a_b@under.example"]);
    await suggest(owner, "\u0000\u0007").expect(400);
  });

  it("counts messages, not the roles an address has in one, and never dates mail in the future", async () => {
    const { owner } = await workspace();
    // One message: pat sends it and copies themselves, in two casings.
    await receive(owner, { from: "pat@client.example", cc: ["pat@client.example", "PAT@client.example"] });
    // A sender who dates their mail in 2100.
    await receive(owner, { from: "future@client.example", at: new Date("2100-01-01T00:00:00Z") });

    const [pat] = (await suggest(owner, "pat").expect(200)).body.data;
    expect(pat).toMatchObject({ email: "pat@client.example", timesSeen: 1, timesWritten: 0 });
    const [future] = (await suggest(owner, "future").expect(200)).body.data;
    expect(new Date(future.lastSeenAt).getTime()).toBeLessThanOrEqual(Date.now());
  });
});

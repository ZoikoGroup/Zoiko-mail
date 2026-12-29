import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppUserStatus, MembershipRole, PlatformRole } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { hashPassword } from "../src/common/utils/password.js";
import { authHeader, platformSignIn, registerUser, stepUpHeader, throughMfa } from "./helpers.js";
import { verifyPassword } from "../src/common/utils/password.js";
import type { GoogleProfile } from "../src/modules/auth/google.verifier.js";

/**
 * Google's ID-token check, stubbed only while a test names the profile Google
 * would vouch for: a real token can only come from Google's consent screen.
 * With no profile set the real verifier runs, so a request that only needs to
 * get past schema validation still meets Google's own refusal.
 */
const google = vi.hoisted(() => ({ profile: null as GoogleProfile | null }));
vi.mock("../src/modules/auth/google.verifier.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/modules/auth/google.verifier.js")>();
  return {
    ...actual,
    verifyGoogleIdToken: async (credential: string) => google.profile ?? actual.verifyGoogleIdToken(credential),
  };
});

const app = createApp();

/**
 * The Member sign-in and the console gate.
 *
 * The Member login (the main /login page: password, Google or Microsoft, sent
 * with `workspace: "MEMBER"`) opens the Member workspace and nothing else, and
 * only for an account with Member access: a personal mailbox whose Workspace
 * Access setting lists Member, or no personal mailbox yet (it is created with
 * Member on first use). Everyone else — a mailbox an admin assigned only to
 * Admin or Support, Zoiko staff, an account in no workspace — is refused with
 * MEMBER_ACCESS_DENIED before any token is minted; it never falls back to a
 * console. The session it opens acts as a member, whatever the role.
 *
 * The console login (/login/admin, no `workspace`) opens the role's own
 * console only when the admin's Workspace Access setting on the person's
 * mailbox lists it — with two safeguards: an Owner always reaches Owner, and a
 * person without a personal mailbox falls back to their role. Otherwise it
 * opens the Member workspace if that is allowed, and refuses if neither is.
 * There is no per-mailbox sign-in link.
 */

const PASSWORD = "Password123!";

let sequence = 0;
const unique = (prefix: string) => `${prefix}-${Date.now()}-${++sequence}`;

/** An Owner, signed in to the Owner console. */
async function ownerOf(prefix: string) {
  return registerUser(app, { email: `${unique(prefix)}-owner@zoiko.test` });
}

/** A person with `role` in the owner's workspace, optionally with a personal mailbox. */
async function person(
  owner: Awaited<ReturnType<typeof ownerOf>>,
  role: MembershipRole,
  mailboxWorkspaces?: MembershipRole[]
) {
  const email = `${unique(role.toLowerCase())}@zoiko.test`;
  await prisma.appUser.create({
    data: {
      email,
      displayName: email.split("@")[0]!,
      passwordHash: await hashPassword(PASSWORD),
      status: "ACTIVE",
      emailVerifiedAt: new Date(),
    },
  });
  const added = await request(app)
    .post("/api/v1/membership/members")
    .set(authHeader(owner.accessToken))
    .send({ email, role })
    .expect(201);
  const membershipId = added.body.data.id as string;
  const mailbox = mailboxWorkspaces
    ? await prisma.mailbox.create({
        data: {
          tenantId: owner.tenantId,
          membershipId,
          address: `${unique("mbx")}@zoiko.test`,
          workspaces: mailboxWorkspaces,
        },
        select: { id: true },
      })
    : null;
  return { email, membershipId, mailbox };
}

/** Sign in through /auth/login (and past MFA when the role needs it). */
async function signIn(
  email: string,
  extras: { tenantId?: string; workspace?: string } = {},
  mfaSecret?: string | null
) {
  const response = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password: PASSWORD, ...extras })
    .expect(200);
  const data = (await throughMfa(app, response, mfaSecret)).body.data;
  const session = data.session ?? data;
  return {
    state: data.state as string,
    data,
    workspace: session.workspace as string | undefined,
    accessToken: session.accessToken as string,
    refreshToken: session.refreshToken as string,
  };
}

const me = (token: string) => request(app).get("/api/v1/auth/me").set(authHeader(token));

/** An account outside any workspace: Zoiko staff, or someone never invited. */
async function account(
  prefix: string,
  extras: { platformRole?: PlatformRole; status?: AppUserStatus; emailVerifiedAt?: Date | null } = {}
) {
  const email = `${unique(prefix)}@zoiko.test`;
  await prisma.appUser.create({
    data: {
      email,
      displayName: prefix,
      passwordHash: await hashPassword(PASSWORD),
      status: "ACTIVE",
      emailVerifiedAt: new Date(),
      ...extras,
    },
  });
  return email;
}

/** Add an existing person to another owner's workspace, optionally with a personal mailbox there. */
async function joinAnother(
  owner: Awaited<ReturnType<typeof ownerOf>>,
  email: string,
  role: MembershipRole,
  mailboxWorkspaces?: MembershipRole[]
) {
  const added = await request(app)
    .post("/api/v1/membership/members")
    .set(authHeader(owner.accessToken))
    .send({ email, role })
    .expect(201);
  const membershipId = added.body.data.id as string;
  if (mailboxWorkspaces) {
    await prisma.mailbox.create({
      data: { tenantId: owner.tenantId, membershipId, address: `${unique("mbx")}@zoiko.test`, workspaces: mailboxWorkspaces },
    });
  }
  return membershipId;
}

/** A password sign-in from the Member login page, unasserted. */
const memberLogin = (email: string, extras: Record<string, unknown> = {}) =>
  request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD, workspace: "MEMBER", ...extras });

/** Sessions (refresh-token rows) ever issued to this account. */
const sessionsOf = (email: string) => prisma.refreshToken.count({ where: { user: { email } } });

/**
 * The Member login refuses `email` with MEMBER_ACCESS_DENIED for `reason`,
 * and the refusal hands out nothing: no tokens in the body, no new session row.
 */
async function refusedAtMemberLogin(email: string, reason: string) {
  const before = await sessionsOf(email);
  const refused = await memberLogin(email).expect(403);
  expect(refused.body.error.code).toBe("MEMBER_ACCESS_DENIED");
  expect(refused.body.error.details.reason).toBe(reason);
  expect(refused.body.data).toBeUndefined();
  expect(await sessionsOf(email)).toBe(before);
  return refused;
}

describe("Member login", () => {
  it("opens the Member workspace for an Admin whose mailbox is assigned to Admin, acting as a member", async () => {
    const owner = await ownerOf("ml-admin");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);

    const session = await signIn(admin.email, { workspace: "MEMBER" });
    expect(session.state).toBe("SIGNED_IN");
    expect(session.workspace).toBe("MEMBER");

    const who = await me(session.accessToken).expect(200);
    expect(who.body.data.workspace).toBe("MEMBER");
    expect(who.body.data.membership.role).toBe("MEMBER");

    // The role still holds admin rights, but this session does not.
    await request(app).get("/api/v1/mail/admin/mailboxes").set(authHeader(session.accessToken)).expect(403);
  });

  it("opens the Member workspace for an Owner too", async () => {
    const owner = await ownerOf("ml-owner");
    const session = await signIn(owner.email, { workspace: "MEMBER" }, owner.mfaSecret);
    expect(session.workspace).toBe("MEMBER");
    const who = await me(session.accessToken).expect(200);
    expect(who.body.data.membership.role).toBe("MEMBER");
  });

  it("opens the Member workspace for a Support seat, which could not hold one before", async () => {
    const owner = await ownerOf("ml-support");
    const support = await person(owner, "SUPPORT", ["MEMBER", "SUPPORT"]);
    const session = await signIn(support.email, { workspace: "MEMBER" });
    expect(session.workspace).toBe("MEMBER");
    const who = await me(session.accessToken).expect(200);
    expect(who.body.data.membership.role).toBe("MEMBER");
  });

  it("accepts only MEMBER as a requested workspace", async () => {
    const owner = await ownerOf("ml-escalate");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    await request(app)
      .post("/api/v1/auth/login")
      .send({ email: member.email, password: PASSWORD, workspace: "ADMIN" })
      .expect(400);
    await request(app)
      .post("/api/v1/auth/login")
      .send({ email: member.email, password: PASSWORD, workspace: "OWNER" })
      .expect(400);
  });

  it("keeps the Member intent through workspace selection", async () => {
    const owner = await ownerOf("ml-select");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    // A second workspace, so sign-in has to ask which.
    const other = await ownerOf("ml-select-other");
    await request(app)
      .post("/api/v1/membership/members")
      .set(authHeader(other.accessToken))
      .send({ email: admin.email, role: "MEMBER" })
      .expect(201);

    const first = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: admin.email, password: PASSWORD, workspace: "MEMBER" })
      .expect(200);
    expect(first.body.data.state).toBe("WORKSPACE_SELECTION");

    const picked = await request(app)
      .post("/api/v1/auth/select-workspace")
      .send({ selectionToken: first.body.data.selectionToken, tenantId: owner.tenantId })
      .expect(200);
    const data = (await throughMfa(app, picked)).body.data;
    expect(data.state).toBe("SIGNED_IN");
    expect((data.session ?? data).workspace).toBe("MEMBER");
  });
});

/**
 * Who the Member login turns away, and what the same account still gets on
 * the console login, which this change leaves alone.
 */
describe("Member access on the Member login", () => {
  it("refuses an account whose mailbox is not assigned to Member, and leaves its console open", async () => {
    const owner = await ownerOf("ma-nomember");
    const admin = await person(owner, "ADMIN", ["ADMIN"]);
    const support = await person(owner, "SUPPORT", ["SUPPORT"]);

    // Credentials are right, but neither mailbox lists Member: refused, never
    // routed to the Admin or Support console instead.
    await refusedAtMemberLogin(admin.email, "no_member_access");
    await refusedAtMemberLogin(support.email, "no_member_access");

    // The console login is unchanged: each opens the console assigned to it.
    expect((await signIn(admin.email)).workspace).toBe("ADMIN");
    expect((await signIn(support.email)).workspace).toBe("SUPPORT");
  });

  it("refuses Zoiko staff, who keep the staff console", async () => {
    const staff = await account("ma-staff", { platformRole: "SUPPORT" });

    await refusedAtMemberLogin(staff, "staff");

    // platformSignIn throws unless the console login still lands on STAFF_CONSOLE.
    expect(await platformSignIn(app, staff, PASSWORD)).toBeTruthy();
  });

  it("refuses an account in no workspace, or one that never finished registering", async () => {
    const loner = await account("ma-loner");
    const unverified = await account("ma-unverified", { status: "PENDING_VERIFICATION", emailVerifiedAt: null });

    // Both would otherwise be sent on to create a workspace, which is the
    // Owner console rather than the Member workspace.
    await refusedAtMemberLogin(loner, "no_workspace");
    await refusedAtMemberLogin(unverified, "no_workspace");

    // The console login still offers those next steps.
    const created = await request(app).post("/api/v1/auth/login").send({ email: loner, password: PASSWORD }).expect(200);
    expect(created.body.data.state).toBe("NO_WORKSPACE");
    expect(created.body.data.pendingToken).toBeTruthy();
    const verify = await request(app).post("/api/v1/auth/login").send({ email: unverified, password: PASSWORD }).expect(200);
    expect(verify.body.data.state).toBe("EMAIL_VERIFICATION_REQUIRED");
  });

  it("opens the one workspace that allows Member when the person belongs to several", async () => {
    const allowed = await ownerOf("ma-multi-a");
    const member = await person(allowed, "MEMBER", ["MEMBER"]);
    const excluded = await ownerOf("ma-multi-b");
    await joinAnother(excluded, member.email, "MEMBER", ["SUPPORT"]);

    // Only one workspace qualifies, so there is nothing to choose.
    const signedIn = await memberLogin(member.email).expect(200);
    expect(signedIn.body.data.state).toBe("SIGNED_IN");
    expect(signedIn.body.data.tenant.id).toBe(allowed.tenantId);
    expect(signedIn.body.data.session.workspace).toBe("MEMBER");

    // The console login still asks, offering both.
    const consoleLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: member.email, password: PASSWORD })
      .expect(200);
    expect(consoleLogin.body.data.state).toBe("WORKSPACE_SELECTION");
    const offered = (consoleLogin.body.data.workspaces as Array<{ id: string }>).map((w) => w.id).sort();
    expect(offered).toEqual([allowed.tenantId, excluded.tenantId].sort());
  });

  it("offers only workspaces that allow Member, and picking another opens nothing", async () => {
    const allowed = await ownerOf("ma-pick-a");
    const member = await person(allowed, "MEMBER", ["MEMBER"]);
    const excluded = await ownerOf("ma-pick-b");
    await joinAnother(excluded, member.email, "MEMBER", ["ADMIN"]);
    // No personal mailbox here yet: Member access by default.
    const noMailbox = await ownerOf("ma-pick-c");
    await joinAnother(noMailbox, member.email, "MEMBER");

    const first = await memberLogin(member.email).expect(200);
    expect(first.body.data.state).toBe("WORKSPACE_SELECTION");
    const offered = (first.body.data.workspaces as Array<{ id: string }>).map((w) => w.id).sort();
    expect(offered).toEqual([allowed.tenantId, noMailbox.tenantId].sort());

    // Naming the excluded workspace anyway (a hand-made request) is not a way in.
    const forced = await request(app)
      .post("/api/v1/auth/select-workspace")
      .send({ selectionToken: first.body.data.selectionToken, tenantId: excluded.tenantId })
      .expect(200);
    expect(forced.body.data.state).toBe("WORKSPACE_SELECTION");
    expect((forced.body.data.workspaces as Array<{ id: string }>).map((w) => w.id)).not.toContain(excluded.tenantId);
    // This person's sessions only: the workspace's owner has their own there.
    const openedIn = (tenantId: string) => prisma.refreshToken.count({ where: { tenantId, user: { email: member.email } } });
    expect(await openedIn(excluded.tenantId)).toBe(0);

    const picked = await request(app)
      .post("/api/v1/auth/select-workspace")
      .send({ selectionToken: forced.body.data.selectionToken, tenantId: allowed.tenantId })
      .expect(200);
    expect(picked.body.data.state).toBe("SIGNED_IN");
    expect(picked.body.data.session.workspace).toBe("MEMBER");
    expect(picked.body.data.session.tenant.id).toBe(allowed.tenantId);
    expect(await openedIn(allowed.tenantId)).toBe(1);
    expect(await openedIn(excluded.tenantId)).toBe(0);
  });

  it("ends a Member session when Member is unticked, refuses to refresh it, and leaves the console open", async () => {
    const owner = await ownerOf("ma-revoke");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    const session = await signIn(admin.email, { workspace: "MEMBER" });
    expect(session.workspace).toBe("MEMBER");
    await request(app).get("/api/v1/mail").set(authHeader(session.accessToken)).expect(200);

    await request(app)
      .put(`/api/v1/mail/admin/mailboxes/${admin.mailbox!.id}/workspaces`)
      .set(authHeader(owner.accessToken))
      .send({ workspaces: ["ADMIN"] })
      .expect(200);

    // The live session is refused on its next request, with a message that
    // does not promise a Member workspace to fall back to.
    const refused = await request(app).get("/api/v1/mail").set(authHeader(session.accessToken)).expect(403);
    expect(refused.body.error.code).toBe("WORKSPACE_ACCESS_NOT_ASSIGNED");
    expect(refused.body.error.details.workspace).toBe("MEMBER");
    expect(refused.body.error.message).toMatch(/access to the Member workspace was removed/);

    const refresh = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: session.refreshToken })
      .expect(403);
    expect(refresh.body.error.code).toBe("WORKSPACE_ACCESS_NOT_ASSIGNED");

    // Signing in again on the Member login is refused; the console still opens.
    await refusedAtMemberLogin(admin.email, "no_member_access");
    expect((await signIn(admin.email)).workspace).toBe("ADMIN");
  });

  /** An invitation, and a password the invitee chose (the setup link or a reset does this for real). */
  async function invitation(owner: Awaited<ReturnType<typeof ownerOf>>, role: MembershipRole) {
    const email = `${unique(`invited-${role.toLowerCase()}`)}@zoiko.test`;
    const created = await request(app)
      .post("/api/v1/membership/invitations")
      .set(authHeader(owner.accessToken))
      .send({ email, role })
      .expect(201);
    await prisma.appUser.update({ where: { email }, data: { passwordHash: await hashPassword(PASSWORD) } });
    return { email, membershipId: created.body.data.membership.id as string };
  }

  /** The pending token the Member login hands an invitee, for the acceptance screen. */
  async function pendingInvitation(email: string) {
    const pending = await memberLogin(email).expect(200);
    expect(pending.body.data.state).toBe("INVITATION_PENDING");
    return pending.body.data.pendingToken as string;
  }

  /** A mailbox for the invited seat that an admin assigned to Support only, not Member. */
  async function supportOnlyMailbox(owner: Awaited<ReturnType<typeof ownerOf>>, membershipId: string) {
    await prisma.mailbox.create({
      data: { tenantId: owner.tenantId, membershipId, address: `${unique("mbx")}@zoiko.test`, workspaces: ["SUPPORT"] },
    });
  }

  it("refuses an invitee whose mailbox excludes Member, and leaves the invitation open", async () => {
    const owner = await ownerOf("ma-invite-refused");
    const invited = await invitation(owner, "MEMBER");
    await supportOnlyMailbox(owner, invited.membershipId);

    await refusedAtMemberLogin(invited.email, "no_member_access");
    const membership = await prisma.tenantMembership.findUniqueOrThrow({
      where: { id: invited.membershipId },
      select: { status: true },
    });
    expect(membership.status).toBe("INVITED");
  });

  it("accepts an invitation from the Member login but withholds the session when Member was removed meanwhile", async () => {
    const owner = await ownerOf("ma-join-refused");
    const invited = await invitation(owner, "MEMBER");
    // The sign-in offers the invitation; an admin then gives the seat a
    // mailbox without Member before the invitee accepts.
    const pendingToken = await pendingInvitation(invited.email);
    await supportOnlyMailbox(owner, invited.membershipId);

    const refused = await request(app)
      .post("/api/v1/auth/join-workspace")
      .set(authHeader(pendingToken))
      .send({ membershipId: invited.membershipId, workspace: "MEMBER" })
      .expect(403);
    expect(refused.body.error.code).toBe("MEMBER_ACCESS_DENIED");

    // The invitation is accepted all the same; only the session is withheld.
    const membership = await prisma.tenantMembership.findUniqueOrThrow({
      where: { id: invited.membershipId },
      select: { status: true },
    });
    expect(membership.status).toBe("ACTIVE");
    expect(await sessionsOf(invited.email)).toBe(0);

    // Once an admin ticks Member, the Member login opens it.
    await prisma.mailbox.update({
      where: { membershipId: invited.membershipId },
      data: { workspaces: ["MEMBER", "SUPPORT"] },
    });
    expect((await signIn(invited.email, { workspace: "MEMBER" })).workspace).toBe("MEMBER");
  });

  it("joins an invited Admin from the Member login in the Member workspace, not the console", async () => {
    const owner = await ownerOf("ma-join-admin");
    const invited = await invitation(owner, "ADMIN");
    const pendingToken = await pendingInvitation(invited.email);

    const joined = await request(app)
      .post("/api/v1/auth/join-workspace")
      .set(authHeader(pendingToken))
      .send({ membershipId: invited.membershipId, workspace: "MEMBER" })
      .expect(201);
    // No second factor (a Member session owes none) and no Admin console.
    expect(joined.body.data.state).toBe("SIGNED_IN");
    expect(joined.body.data.session.workspace).toBe("MEMBER");
    const who = await me(joined.body.data.session.accessToken).expect(200);
    expect(who.body.data.membership.role).toBe("MEMBER");
  });
});

describe("console gate on the standard login", () => {
  it("opens the Admin console only when the admin's mailbox is assigned to it", async () => {
    const owner = await ownerOf("gate-admin");
    const authorised = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    const memberOnly = await person(owner, "ADMIN", ["MEMBER"]);

    expect((await signIn(authorised.email)).workspace).toBe("ADMIN");

    // Not authorised: lands in Member, never in Admin.
    const reduced = await signIn(memberOnly.email);
    expect(reduced.workspace).toBe("MEMBER");
    await request(app).get("/api/v1/mail/admin/mailboxes").set(authHeader(reduced.accessToken)).expect(403);
  });

  it("does not close the Admin console when the first mail is opened through the Member login", async () => {
    const owner = await ownerOf("gate-firstuse");
    const admin = await person(owner, "ADMIN");
    const memberSession = await signIn(admin.email, { workspace: "MEMBER" });
    // Opening mail creates the person's own mailbox on first use.
    await request(app).get("/api/v1/mail").set(authHeader(memberSession.accessToken)).expect(200);
    const created = await prisma.mailbox.findUniqueOrThrow({
      where: { membershipId: admin.membershipId },
      select: { workspaces: true },
    });
    expect(created.workspaces).toEqual(["MEMBER", "ADMIN"]);
    expect((await signIn(admin.email)).workspace).toBe("ADMIN");
  });

  it("falls back to the role for a person with no personal mailbox", async () => {
    const owner = await ownerOf("gate-nomailbox");
    const admin = await person(owner, "ADMIN");
    expect((await signIn(admin.email)).workspace).toBe("ADMIN");
  });

  it("always lets an Owner into the Owner console", async () => {
    const owner = await ownerOf("gate-owner");
    await prisma.mailbox.create({
      data: {
        tenantId: owner.tenantId,
        membershipId: owner.membershipId,
        address: `${unique("own")}@zoiko.test`,
        workspaces: ["MEMBER"],
      },
    });
    const session = await signIn(owner.email, {}, owner.mfaSecret);
    expect(session.workspace).toBe("OWNER");
  });

  it("opens the Support console only when assigned, otherwise the Member workspace", async () => {
    const owner = await ownerOf("gate-support");
    const assigned = await person(owner, "SUPPORT", ["SUPPORT"]);
    const unassigned = await person(owner, "SUPPORT", ["MEMBER"]);
    expect((await signIn(assigned.email)).workspace).toBe("SUPPORT");
    expect((await signIn(unassigned.email)).workspace).toBe("MEMBER");
  });

  it("ends a live Admin session on its next request when Admin is unticked, and refuses to refresh it", async () => {
    const owner = await ownerOf("gate-revoke");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    const session = await signIn(admin.email);
    expect(session.workspace).toBe("ADMIN");
    await request(app).get("/api/v1/mail/admin/mailboxes").set(authHeader(session.accessToken)).expect(200);

    await request(app)
      .put(`/api/v1/mail/admin/mailboxes/${admin.mailbox!.id}/workspaces`)
      .set(authHeader(owner.accessToken))
      .send({ workspaces: ["MEMBER"] })
      .expect(200);

    const refused = await request(app)
      .get("/api/v1/mail/admin/mailboxes")
      .set(authHeader(session.accessToken))
      .expect(403);
    expect(refused.body.error.code).toBe("WORKSPACE_ACCESS_NOT_ASSIGNED");

    const refresh = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: session.refreshToken })
      .expect(403);
    expect(refresh.body.error.code).toBe("WORKSPACE_ACCESS_NOT_ASSIGNED");

    // Signing in again lands in the Member workspace.
    expect((await signIn(admin.email)).workspace).toBe("MEMBER");
  });

  it("stops an admin unticking their own current console, but lets another admin do it", async () => {
    const owner = await ownerOf("gate-self");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    const session = await signIn(admin.email);

    const own = await request(app)
      .put(`/api/v1/mail/admin/mailboxes/${admin.mailbox!.id}/workspaces`)
      .set(authHeader(session.accessToken))
      .send({ workspaces: ["MEMBER"] })
      .expect(409);
    expect(own.body.error.details.reason).toBe("OWN_CURRENT_WORKSPACE");

    await request(app)
      .put(`/api/v1/mail/admin/mailboxes/${admin.mailbox!.id}/workspaces`)
      .set(authHeader(owner.accessToken))
      .send({ workspaces: ["MEMBER"] })
      .expect(200);
  });
});

/**
 * The per-mailbox sign-in link is retired: its public resolve endpoint told
 * anyone holding a link the owner's email. Nothing serves or lists it now.
 */
describe("retired Member sign-in link", () => {
  it("no longer resolves a key publicly", async () => {
    const owner = await ownerOf("link-gone");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const { memberLoginKey } = await prisma.mailbox.findUniqueOrThrow({
      where: { id: member.mailbox!.id },
      select: { memberLoginKey: true },
    });
    await request(app).get(`/api/v1/auth/member-login/${memberLoginKey}`).expect(404);
  });

  it("is not listed on the Mailboxes page", async () => {
    const owner = await ownerOf("link-unlisted");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const listed = await request(app).get("/api/v1/mail/admin/mailboxes").set(authHeader(owner.accessToken)).expect(200);
    const rows = (listed.body.data.items ?? listed.body.data) as Array<Record<string, unknown>>;
    const row = rows.find((entry) => entry.id === member.mailbox!.id)!;
    expect(row).not.toHaveProperty("memberLoginKey");
    expect(row).not.toHaveProperty("memberLoginUrl");
  });

  it("can no longer be regenerated", async () => {
    const owner = await ownerOf("link-noregen");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    await request(app)
      .post(`/api/v1/mail/admin/mailboxes/${member.mailbox!.id}/member-login-link/regenerate`)
      .set(authHeader(owner.accessToken))
      .expect(404);
  });
});

/**
 * The reported failure: an admin sets a mailbox's password on the Mailboxes
 * page, and the Member login rejects it. The password was saved correctly —
 * on the owner's account, whose email differs from the mailbox address — but
 * sign-in looked accounts up by account email only, so the mailbox address
 * people are actually given was an "unknown email".
 */
describe("signing in with a mailbox address", () => {
  const NEW_PASSWORD = "Fresh-Passw0rd";

  const login = (email: string, password: string, extras: Record<string, unknown> = {}) =>
    request(app).post("/api/v1/auth/login").send({ email, password, ...extras });

  async function adminSetsPassword(owner: Awaited<ReturnType<typeof ownerOf>>, mailboxId: string) {
    await request(app)
      .post(`/api/v1/mail/admin/mailboxes/${mailboxId}/credentials`)
      .set({ ...authHeader(owner.accessToken), ...(await stepUpHeader(app, owner.accessToken)) })
      .send({ newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD })
      .expect(200);
  }

  it("accepts the password an admin set, at the mailbox address, on the Member login", async () => {
    const owner = await ownerOf("addr-reset");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const address = (await prisma.mailbox.findUniqueOrThrow({ where: { id: member.mailbox!.id } })).address;
    expect(address).not.toBe(member.email);

    await adminSetsPassword(owner, member.mailbox!.id);

    // Persisted: the stored hash verifies the new password and not the old one.
    const stored = await prisma.appUser.findUniqueOrThrow({ where: { email: member.email } });
    expect(await verifyPassword(NEW_PASSWORD, stored.passwordHash)).toBe(true);
    expect(await verifyPassword(PASSWORD, stored.passwordHash)).toBe(false);

    const viaMailbox = await login(address, NEW_PASSWORD, { workspace: "MEMBER" }).expect(200);
    expect(viaMailbox.body.data.state).toBe("SIGNED_IN");
    expect(viaMailbox.body.data.session.workspace).toBe("MEMBER");
    expect(viaMailbox.body.data.tenant.id).toBe(owner.tenantId);
    // The address is case-insensitive, as people type it.
    await login(address.toUpperCase(), NEW_PASSWORD, { workspace: "MEMBER" }).expect(200);

    // The account email still works, and the old password does not.
    await login(member.email, NEW_PASSWORD, { workspace: "MEMBER" }).expect(200);
    await login(address, PASSWORD, { workspace: "MEMBER" }).expect(401);
  });

  it("opens the mailbox's own workspace when the owner belongs to several", async () => {
    const owner = await ownerOf("addr-tenant");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const other = await ownerOf("addr-tenant-other");
    await request(app)
      .post("/api/v1/membership/members")
      .set(authHeader(other.accessToken))
      .send({ email: member.email, role: "MEMBER" })
      .expect(201);
    const address = (await prisma.mailbox.findUniqueOrThrow({ where: { id: member.mailbox!.id } })).address;

    // By account email the person must choose; by mailbox address the mailbox decides.
    expect((await login(member.email, PASSWORD, { workspace: "MEMBER" }).expect(200)).body.data.state).toBe(
      "WORKSPACE_SELECTION"
    );
    const viaMailbox = await login(address, PASSWORD, { workspace: "MEMBER" }).expect(200);
    expect(viaMailbox.body.data.state).toBe("SIGNED_IN");
    expect(viaMailbox.body.data.tenant.id).toBe(owner.tenantId);
  });

  it("keeps access to the workspaces assigned to the mailbox", async () => {
    const owner = await ownerOf("addr-scope");
    const admin = await person(owner, "ADMIN", ["MEMBER"]);
    const address = (await prisma.mailbox.findUniqueOrThrow({ where: { id: admin.mailbox!.id } })).address;

    // Assigned to Member only: the standard login cannot open Admin by address either.
    const standard = await login(address, PASSWORD).expect(200);
    const data = (await throughMfa(app, standard)).body.data;
    expect((data.session ?? data).workspace).toBe("MEMBER");

    // A member whose mailbox is not assigned to Member. This used to sign in
    // and be refused only by the mail routes (MAILBOX_NOT_IN_WORKSPACE). The
    // Member login now requires Member access, so it is refused at sign-in,
    // by address as by account email, and no session is issued at all.
    const member = await person(owner, "MEMBER", ["SUPPORT"]);
    const memberAddress = (await prisma.mailbox.findUniqueOrThrow({ where: { id: member.mailbox!.id } })).address;
    const refused = await login(memberAddress, PASSWORD, { workspace: "MEMBER" }).expect(403);
    expect(refused.body.error.code).toBe("MEMBER_ACCESS_DENIED");
    expect(await sessionsOf(member.email)).toBe(0);

    // Nor does the console login fall back to Member for them any more: the
    // role's console (Member) is not assigned either, so it opens nothing.
    const viaConsole = await login(memberAddress, PASSWORD).expect(403);
    expect(viaConsole.body.error.code).toBe("WORKSPACE_ACCESS_NOT_ASSIGNED");
    expect(await sessionsOf(member.email)).toBe(0);
  });

  it("refuses an address owned by different people in different workspaces", async () => {
    const shared = `${unique("same")}@zoiko.test`;
    for (const prefix of ["addr-amb-a", "addr-amb-b"]) {
      const owner = await ownerOf(prefix);
      const member = await person(owner, "MEMBER");
      await prisma.mailbox.create({
        data: { tenantId: owner.tenantId, membershipId: member.membershipId, address: shared },
      });
    }
    const refused = await login(shared, PASSWORD).expect(401);
    expect(refused.body.error.message).toBe("Invalid email or password");
  });

  it("never signs anyone in through a shared mailbox or a removed owner's mailbox", async () => {
    const owner = await ownerOf("addr-none");
    const team = await prisma.mailbox.create({
      data: { tenantId: owner.tenantId, address: `${unique("team")}@zoiko.test`, type: "SHARED" },
      select: { address: true },
    });
    await login(team.address, PASSWORD).expect(401);

    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const address = (await prisma.mailbox.findUniqueOrThrow({ where: { id: member.mailbox!.id } })).address;
    await prisma.tenantMembership.update({ where: { id: member.membershipId }, data: { status: "REMOVED" } });
    await login(address, PASSWORD).expect(401);
  });

  it("sends a reset code for a mailbox address to the owner's account", async () => {
    const owner = await ownerOf("addr-forgot");
    const member = await person(owner, "MEMBER", ["MEMBER"]);
    const address = (await prisma.mailbox.findUniqueOrThrow({ where: { id: member.mailbox!.id } })).address;
    const user = await prisma.appUser.findUniqueOrThrow({ where: { email: member.email } });

    await request(app).post("/api/v1/auth/forgot-password").send({ email: address }).expect(200);
    const requested = await prisma.auditEvent.findFirst({
      where: { eventType: "PASSWORD_RESET_REQUESTED", targetId: user.id },
    });
    expect(requested).not.toBeNull();
  });
});

/**
 * The Member login asks for no second factor: the session it opens acts as a
 * member. The second factor stays on every sign-in that opens a privileged
 * console.
 */
describe("second factor", () => {
  const login = (email: string, extras: Record<string, unknown> = {}) =>
    request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD, ...extras }).expect(200);

  it("is not asked on the Member login, even for an Admin or Owner", async () => {
    const owner = await ownerOf("mfa-member");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);

    const adminMember = await login(admin.email, { workspace: "MEMBER" });
    expect(adminMember.body.data.state).toBe("SIGNED_IN");
    expect(adminMember.body.data.session.workspace).toBe("MEMBER");

    const ownerMember = await login(owner.email, { workspace: "MEMBER" });
    expect(ownerMember.body.data.state).toBe("SIGNED_IN");
    expect(ownerMember.body.data.session.workspace).toBe("MEMBER");
    // And it is still a member session, not an owner one.
    await request(app)
      .get("/api/v1/mail/admin/mailboxes")
      .set(authHeader(ownerMember.body.data.accessToken))
      .expect(403);
  });

  it("is still asked on the standard login for the Admin and Owner consoles", async () => {
    const owner = await ownerOf("mfa-standard");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    expect((await login(admin.email)).body.data.state).toMatch(/^MFA_(REQUIRED|ENROLLMENT_REQUIRED)$/);
    expect((await login(owner.email)).body.data.state).toMatch(/^MFA_(REQUIRED|ENROLLMENT_REQUIRED)$/);
  });
});

/**
 * Google on the Member login. It used to be refused there outright (the
 * Member workspace was email and password only, decision of 14 Oct 2026);
 * since 22 Dec 2026 the main sign-in page is Member-only with Google on it, so
 * a Google sign-in asking for MEMBER is held to the same Member-access rule as
 * a password one, and never opens a console.
 */
describe("Google sign-in", () => {
  afterEach(() => {
    google.profile = null;
  });

  const googleLogin = (extras: Record<string, unknown> = {}) =>
    request(app).post("/api/v1/auth/google").send({ idToken: "stubbed", ...extras });

  const vouchFor = (email: string): GoogleProfile =>
    (google.profile = { providerUserId: unique("google-sub"), email, displayName: "Google Person", avatarUrl: null });

  it("opens the Member workspace for an account with Member access, acting as a member", async () => {
    const owner = await ownerOf("g-member");
    const admin = await person(owner, "ADMIN", ["MEMBER", "ADMIN"]);
    vouchFor(admin.email);

    const res = await googleLogin({ workspace: "MEMBER" }).expect(200);
    // No second factor, as on the password Member login, and never the console.
    expect(res.body.data.state).toBe("SIGNED_IN");
    expect(res.body.data.session.workspace).toBe("MEMBER");
    expect(res.body.data.tenant.id).toBe(owner.tenantId);
    const who = await me(res.body.data.accessToken).expect(200);
    expect(who.body.data.membership.role).toBe("MEMBER");
    await request(app).get("/api/v1/mail/admin/mailboxes").set(authHeader(res.body.data.accessToken)).expect(403);
  });

  it("refuses a Google address with no Zoiko Mail account, and creates none", async () => {
    const email = `${unique("g-stranger")}@zoiko.test`;
    const profile = vouchFor(email);

    const refused = await googleLogin({ workspace: "MEMBER" }).expect(403);
    expect(refused.body.error.code).toBe("MEMBER_ACCESS_DENIED");
    expect(refused.body.error.details.reason).toBe("no_account");
    expect(await prisma.appUser.count({ where: { email } })).toBe(0);
    expect(await prisma.userIdentity.count({ where: { providerUserId: profile.providerUserId } })).toBe(0);

    // The console sign-in still creates the account, as before, and sends it
    // on to create a workspace.
    const created = await googleLogin().expect(200);
    expect(created.body.data.state).toBe("NO_WORKSPACE");
    expect(await prisma.appUser.count({ where: { email } })).toBe(1);
  });

  it("refuses a Google sign-in whose mailbox is not assigned to Member", async () => {
    const owner = await ownerOf("g-nomember");
    const support = await person(owner, "SUPPORT", ["SUPPORT"]);
    vouchFor(support.email);

    const refused = await googleLogin({ workspace: "MEMBER" }).expect(403);
    expect(refused.body.error.code).toBe("MEMBER_ACCESS_DENIED");
    expect(refused.body.error.details.reason).toBe("no_member_access");
    expect(await sessionsOf(support.email)).toBe(0);
  });

  it("accepts only MEMBER as a requested workspace", async () => {
    await googleLogin({ workspace: "ADMIN" }).expect(400);
    await googleLogin({ workspace: "OWNER" }).expect(400);
  });

  it("still accepts an ordinary Google sign-in request past validation", async () => {
    // No profile is stubbed, so the real verifier refuses this fake token,
    // but not this schema: the console sign-in's Google path is untouched.
    const response = await request(app).post("/api/v1/auth/google").send({ idToken: "any-id-token" });
    expect(response.status).not.toBe(400);
  });
});

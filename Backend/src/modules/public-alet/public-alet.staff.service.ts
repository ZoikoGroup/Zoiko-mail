import { Prisma, type PublicAletVersionStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { env } from "../../config/env.js";
import { decrypt } from "../../common/utils/encryption.js";
import { CAPABILITY_IDS, COMPONENTS, DEFAULT_LOCALE, FEATURE_SWITCHES, FORM_KINDS, LINK_KEYS, MOVE_GOALS, ONBOARDING_ROUTES, PROBLEM_ROUTES, PROVIDERS, SCREENS, TOPICS, USAGE_EVENTS, aiConfigured, countsOn, reviewedHere, type ContentKind } from "./public-alet.catalog.js";
import { checkedBody, type ContentBody, type CreateContentInput, type WordingInput } from "./public-alet.schema.js";
import { updateSearchIndexSoon } from "./public-alet.index.js";
import { canStore } from "./public-alet.submissions.js";

/**
 * Writing, reviewing and publishing what the public chatbot may say.
 *
 * Two different people are always involved: whoever wrote or submitted a
 * version cannot approve it. Approving, publishing and restoring service are
 * for SUPER_ADMIN; any staff member can write a draft, and any staff member
 * can withdraw something or stop the chatbot, because taking a wrong
 * statement down should not wait for a particular person.
 */
export interface StaffActor {
  userId: string;
  requestId?: string;
}

type Tx = Prisma.TransactionClient;

const notFound = () => new AppError("Content version not found", 404, ErrorCodes.NOT_FOUND);
const conflict = (message: string) => new AppError(message, 409, ErrorCodes.CONFLICT);
const forbidden = (message: string) => new AppError(message, 403, ErrorCodes.FORBIDDEN);

/** The token says what the role was at sign-in; publishing asks what it is now. */
async function isPublisher(actor: StaffActor): Promise<boolean> {
  const user = await prisma.appUser.findUnique({
    where: { id: actor.userId },
    select: { platformRole: true, status: true },
  });
  return user?.platformRole === "SUPER_ADMIN" && user.status === "ACTIVE";
}

async function assertPublisher(actor: StaffActor): Promise<void> {
  if (!(await isPublisher(actor))) {
    throw forbidden("Only a super admin can approve or publish public content");
  }
}

/** Only guides and trust statements are searched; the rest are records. */
export function flatten(kind: ContentKind, input: Pick<WordingInput, "title" | "summary"> & { body: unknown }): string {
  if (kind !== "GUIDE" && kind !== "CLAIM") return `${input.title}\n${input.summary}`;
  const b = input.body as ContentBody;
  return [input.title, input.summary, ...b.paragraphs, ...b.background, ...b.steps, b.warning ?? "", ...b.aliases]
    .filter(Boolean)
    .join("\n");
}

type Item = { kind: ContentKind; key: string; topic: string };
const wordingData = (item: Item, input: Omit<WordingInput, "body"> & { body: unknown }) => ({
  title: input.title,
  summary: input.summary,
  body: input.body as Prisma.InputJsonValue,
  searchText: flatten(item.kind, input),
  evidence: input.evidence,
  owner: input.owner,
  requires: input.requires,
  expiresAt: input.expiresAt,
});

const versionView = {
  include: { content: { select: { key: true, kind: true, topic: true, displayRank: true } } },
} satisfies Prisma.PublicAletContentVersionDefaultArgs;

const INBOX_PAGE = 50;
const submissionView = {
  id: true,
  reference: true,
  kind: true,
  category: true,
  status: true,
  priority: true,
  restricted: true,
  contentRefs: true,
  createdAt: true,
  closedAt: true,
  outcome: true,
  result: true,
} satisfies Prisma.PublicAletSubmissionSelect;

async function audit(
  tx: Tx,
  actor: StaffActor,
  eventType: string,
  target: { contentKey?: string; version?: number; reason?: string } = {}
) {
  await tx.publicAletAuditEvent.create({
    data: { eventType, actorUserId: actor.userId, requestId: actor.requestId ?? null, ...target },
  });
}

/** Moves a version on only if it is still where the caller saw it. */
async function transition(
  actor: StaffActor,
  versionId: string,
  from: PublicAletVersionStatus[],
  data: Prisma.PublicAletContentVersionUpdateManyMutationInput,
  eventType: string,
  reason?: string,
  before?: (tx: Tx, version: { contentId: string; locale: string; status: PublicAletVersionStatus; content: Item }) => Promise<void>
) {
  return prisma.$transaction(async (tx) => {
    const version = await tx.publicAletContentVersion.findUnique({ where: { id: versionId }, ...versionView });
    if (!version) throw notFound();
    if (!from.includes(version.status)) {
      throw conflict(`This version is ${version.status.toLowerCase()}, so that is not possible now`);
    }
    await before?.(tx, version);
    const { count } = await tx.publicAletContentVersion.updateMany({
      where: { id: versionId, status: version.status },
      data,
    });
    if (count !== 1) throw conflict("Somebody else changed this version. Reload and try again");
    await audit(tx, actor, eventType, {
      contentKey: version.content.key,
      version: version.version,
      ...(reason ? { reason } : {}),
    });
    return tx.publicAletContentVersion.findUniqueOrThrow({ where: { id: versionId }, ...versionView });
  });
}

export const publicAletStaffService = {
  async overview() {
    const [versions, switches, audits, readiness, used] = await Promise.all([
      prisma.publicAletContentVersion.findMany({
        ...versionView,
        orderBy: [{ content: { kind: "asc" } }, { content: { topic: "asc" } }, { content: { key: "asc" } }, { version: "desc" }],
        take: 500,
      }),
      prisma.publicAletSwitch.findMany({ orderBy: { key: "asc" } }),
      prisma.publicAletAuditEvent.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
      publicAletStaffService.readiness(),
      prisma.publicAletCount.groupBy({ by: ["event"], where: { day: { gte: new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10) } }, _sum: { total: true } }),
    ]);
    const people = await prisma.appUser.findMany({
      where: { id: { in: [...new Set(audits.flatMap((a) => a.actorUserId ?? []))] } },
      select: { id: true, email: true },
    });
    const who = new Map(people.map((p) => [p.id, p.email]));
    return {
      enabledInSettings: env.PUBLIC_ALET_ENABLED,
      versions,
      switches,
      audits: audits.map((a) => ({ ...a, actor: a.actorUserId ? (who.get(a.actorUserId) ?? null) : null })),
      readiness,
      /** The last 30 days, in the order things happen in the chat. */
      usage: { on: countsOn(), totals: USAGE_EVENTS.map((event) => ({ event, total: used.find((u) => u.event === event)?._sum.total ?? 0 })) },
      topics: TOPICS,
      providers: PROVIDERS,
      components: COMPONENTS,
      features: FEATURE_SWITCHES,
      linkKeys: LINK_KEYS,
      capabilities: CAPABILITY_IDS,
    };
  },

  /** What is on, what is missing, and what is waiting, before a release. */
  async readiness() {
    const now = new Date();
    const soon = new Date(now.getTime() + 14 * 86_400_000);
    const live = { status: "PUBLISHED" as const, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
    const [published, unreviewed, expiring, lapsing, waiting, off] = await Promise.all([
      prisma.publicAletContent.findMany({ where: { versions: { some: { ...live, ...reviewedHere() } } }, select: { key: true, kind: true } }),
      prisma.publicAletContentVersion.count({ where: { ...live, approvedByUserId: null } }),
      prisma.publicAletContentVersion.count({
        where: { status: "PUBLISHED", expiresAt: { lte: soon }, content: { kind: { in: ["GUIDE", "CLAIM", "PLAN", "CAPABILITY"] } } },
      }),
      // Service news lapses in hours or days, so it needs its own, shorter warning.
      prisma.publicAletContentVersion.count({
        where: {
          status: "PUBLISHED",
          OR: [
            { content: { kind: "HEALTH" }, expiresAt: { lte: new Date(now.getTime() + 4 * 3_600_000) } },
            { content: { kind: "NOTICE" }, expiresAt: { gt: now, lte: new Date(now.getTime() + 2 * 86_400_000) } },
          ],
        },
      }),
      prisma.publicAletSubmission.count({ where: { status: "NEW" } }),
      prisma.publicAletSwitch.findMany({ where: { disabled: true }, select: { key: true } }),
    ]);
    const stopped = new Set(off.map((s) => s.key));
    const count = (kind: ContentKind) => published.filter((p) => p.kind === kind).length;
    const keys = new Set(published.map((p) => p.key));
    const missing = [...ONBOARDING_ROUTES, ...PROBLEM_ROUTES, ...MOVE_GOALS].map((r) => r.guideKey).filter((k) => !keys.has(k));
    const feature = (key: string, on: boolean, needs: string) => ({
      label: key,
      ok: on && !stopped.has(key),
      detail: stopped.has(key) ? "Stopped by staff" : on ? "On" : needs,
    });
    const storage = "Needs a session length, record period, notice version and encryption key in the settings";
    return [
      feature("chat", env.PUBLIC_ALET_ENABLED, "Off in the settings"),
      feature("ai", aiConfigured(), "Off in the settings, or no key or session length"),
      feature("feedback", canStore() && env.PUBLIC_ALET_FEEDBACK_ENABLED, canStore() ? "Off in the settings" : storage),
      ...SCREENS.map((s) => feature(s, true, "")),
      ...FORM_KINDS.map((k) => feature(`form:${k.toLowerCase()}`, canStore() && env.PUBLIC_ALET_FORMS.includes(k) && (k !== "SALES" || Boolean(env.PUBLIC_ALET_SALES_EMAIL)), canStore() ? (k === "SALES" ? "Off in the settings, or no sales address" : "Off in the settings") : storage)),
      { label: "Guides", ok: missing.length === 0, detail: missing.length ? `Not published: ${missing.join(", ")}` : `${count("GUIDE")} published` },
      { label: "Plans", ok: count("PLAN") > 0, detail: count("PLAN") ? `${count("PLAN")} published` : "None, so visitors are told no price can be verified" },
      { label: "Service status", ok: count("HEALTH") > 0, detail: count("HEALTH") ? "Current" : "Not confirmed, so visitors are told it can't be verified" },
      { label: "Provider support", ok: count("CAPABILITY") > 0, detail: count("CAPABILITY") ? `${count("CAPABILITY")} published` : "None, so every provider shows as not verified" },
      { label: "Reviewed wording", ok: unreviewed === 0, detail: unreviewed ? `${unreviewed} published items were never reviewed${env.NODE_ENV === "production" ? ", so visitors cannot see them" : ""}` : "Everything visible was approved" },
      { label: "Review dates", ok: expiring === 0, detail: expiring ? `${expiring} items have expired or expire within 14 days` : "None due within 14 days" },
      { label: "Status dates", ok: lapsing === 0, detail: lapsing ? `${lapsing} status or notice records have lapsed or lapse soon` : "Nothing about to lapse" },
      { label: "Requests waiting", ok: waiting === 0, detail: waiting ? `${waiting} not opened yet` : "None" },
    ];
  },

  /** Requests and reports. Restricted ones are counted, not listed. */
  async submissions(status: "NEW" | "IN_PROGRESS" | "CLOSED" | undefined, page: number, actor: StaffActor) {
    const full = await isPublisher(actor);
    const where = status ? { status } : { status: { not: "CLOSED" as const } };
    const [items, hidden, ratings] = await Promise.all([
      prisma.publicAletSubmission.findMany({
        where: { ...where, ...(full ? {} : { restricted: false }) },
        // Waiting: the most urgent and oldest first. Finished: the latest first.
        orderBy: status === "CLOSED" ? [{ closedAt: "desc" }] : [{ priority: "asc" }, { createdAt: "asc" }],
        skip: (page - 1) * INBOX_PAGE,
        take: INBOX_PAGE + 1,
        select: submissionView,
      }),
      full ? 0 : prisma.publicAletSubmission.count({ where: { ...where, restricted: true } }),
      prisma.publicAletRating.findMany({ orderBy: { createdAt: "desc" }, take: 2000, select: { helpful: true, contentRefs: true } }),
    ]);
    const tally = new Map<string, { ref: string; helpful: number; notHelpful: number }>();
    for (const { helpful, contentRefs } of ratings) {
      for (const ref of contentRefs) {
        const row = tally.get(ref) ?? { ref, helpful: 0, notHelpful: 0 };
        row[helpful ? "helpful" : "notHelpful"] += 1;
        tally.set(ref, row);
      }
    }
    return { items: items.slice(0, INBOX_PAGE), hasMore: items.length > INBOX_PAGE, hidden, ratings: [...tally.values()].sort((a, b) => b.notHelpful - a.notHelpful).slice(0, 50) };
  },

  /** Opening one is recorded, because it shows somebody's details. */
  async openSubmission(id: string, actor: StaffActor) {
    const full = await isPublisher(actor);
    return prisma.$transaction(async (tx) => {
      const row = await tx.publicAletSubmission.findUnique({ where: { id } });
      if (!row || (row.restricted && !full)) throw new AppError("Request not found", 404, ErrorCodes.NOT_FOUND);
      await audit(tx, actor, "REQUEST_OPENED", { contentKey: row.reference });
      return { ...row, details: JSON.parse(decrypt(row.details)) as Record<string, unknown> };
    });
  },

  async updateSubmission(id: string, input: { status: "NEW" | "IN_PROGRESS" | "CLOSED"; outcome?: string | undefined; result?: string | undefined }, actor: StaffActor) {
    const full = await isPublisher(actor);
    return prisma.$transaction(async (tx) => {
      const row = await tx.publicAletSubmission.findUnique({ where: { id } });
      if (!row || (row.restricted && !full)) throw new AppError("Request not found", 404, ErrorCodes.NOT_FOUND);
      const closing = input.status === "CLOSED";
      await audit(tx, actor, `REQUEST_${input.status}`, { contentKey: row.reference });
      return tx.publicAletSubmission.update({
        where: { id },
        data: { status: input.status, handledByUserId: actor.userId, closedAt: closing ? new Date() : null, outcome: closing ? input.outcome! : null, result: closing ? (input.result ?? null) : null },
        select: submissionView,
      });
    });
  },

  /** When somebody asks for their data to be deleted before its period ends. */
  async deleteSubmission(id: string, reason: string, actor: StaffActor) {
    if (!(await isPublisher(actor))) throw forbidden("Only a super admin can delete a request");
    return prisma.$transaction(async (tx) => {
      const row = await tx.publicAletSubmission.findUnique({ where: { id }, select: { reference: true } });
      if (!row) throw new AppError("Request not found", 404, ErrorCodes.NOT_FOUND);
      await tx.publicAletSubmission.delete({ where: { id } });
      await audit(tx, actor, "REQUEST_DELETED", { contentKey: row.reference, reason });
      return { deleted: true };
    });
  },

  async create(input: CreateContentInput, actor: StaffActor) {
    const { key, kind, topic, displayRank, ...wording } = input;
    try {
      return await prisma.$transaction(async (tx) => {
        const content = await tx.publicAletContent.create({ data: { key, kind, topic, displayRank } });
        const version = await tx.publicAletContentVersion.create({
          data: { contentId: content.id, version: 1, locale: DEFAULT_LOCALE, createdByUserId: actor.userId, ...wordingData({ kind, key, topic }, wording) },
          ...versionView,
        });
        await audit(tx, actor, "CONTENT_DRAFTED", { contentKey: key, version: 1 });
        return version;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw conflict("That key is already used");
      }
      throw error;
    }
  },

  /** A change to reviewed wording: the next version, starting as a draft. */
  async revise(versionId: string, input: WordingInput, actor: StaffActor) {
    return prisma.$transaction(async (tx) => {
      const source = await tx.publicAletContentVersion.findUnique({ where: { id: versionId }, ...versionView });
      if (!source) throw notFound();
      // Serialises two people revising the same item at once.
      await tx.$queryRaw`SELECT id FROM public_alet_content WHERE id = ${source.contentId}::uuid FOR UPDATE`;
      const open = await tx.publicAletContentVersion.count({
        where: { contentId: source.contentId, locale: source.locale, status: { in: ["DRAFT", "REVIEW", "APPROVED"] } },
      });
      if (open) throw conflict("A newer version is already in progress");
      const latest = await tx.publicAletContentVersion.aggregate({
        where: { contentId: source.contentId, locale: source.locale },
        _max: { version: true },
      });
      const next = (latest._max.version ?? 0) + 1;
      const checked = { ...input, body: checkedBody({ ...source.content, ...input }) };
      const version = await tx.publicAletContentVersion.create({
        data: { contentId: source.contentId, version: next, locale: source.locale, createdByUserId: actor.userId, ...wordingData(source.content, checked) },
        ...versionView,
      });
      await audit(tx, actor, "CONTENT_DRAFTED", { contentKey: source.content.key, version: next });
      return version;
    });
  },

  /** The editor becomes the author, so they cannot approve their own edit. */
  async editDraft(versionId: string, input: WordingInput, actor: StaffActor) {
    const version = await prisma.publicAletContentVersion.findUnique({ where: { id: versionId }, ...versionView });
    if (!version) throw notFound();
    const checked = { ...input, body: checkedBody({ ...version.content, ...input }) };
    return transition(actor, versionId, ["DRAFT"], { ...wordingData(version.content, checked), createdByUserId: actor.userId }, "CONTENT_EDITED");
  },

  async submit(versionId: string, actor: StaffActor) {
    const draft = await prisma.publicAletContentVersion.findUnique({ where: { id: versionId }, select: { owner: true } });
    if (draft && !draft.owner) throw conflict("Name the team or person responsible before sending this for review");
    return transition(actor, versionId, ["DRAFT"], { status: "REVIEW", submittedByUserId: actor.userId }, "CONTENT_SUBMITTED");
  },

  async sendBack(versionId: string, reason: string, actor: StaffActor) {
    return transition(actor, versionId, ["REVIEW"], { status: "DRAFT", submittedByUserId: null }, "CONTENT_SENT_BACK", reason);
  },

  async approve(versionId: string, actor: StaffActor) {
    await assertPublisher(actor);
    const version = await prisma.publicAletContentVersion.findUnique({
      where: { id: versionId },
      select: { createdByUserId: true, submittedByUserId: true, expiresAt: true, content: { select: { kind: true } } },
    });
    if (!version) throw notFound();
    if (version.createdByUserId === actor.userId || version.submittedByUserId === actor.userId) {
      throw forbidden("Someone other than the author or submitter must approve this");
    }
    if (!version.expiresAt) throw conflict("Set a review-by date, so this cannot stay up unchecked");
    if (version.expiresAt && version.expiresAt <= new Date()) throw conflict("The review-by date has already passed");
    return transition(
      actor,
      versionId,
      ["REVIEW"],
      { status: "APPROVED", approvedByUserId: actor.userId, approvedAt: new Date() },
      "CONTENT_APPROVED"
    );
  },

  async publish(versionId: string, actor: StaffActor) {
    await assertPublisher(actor);
    const published = await transition(
      actor,
      versionId,
      ["APPROVED"],
      { status: "PUBLISHED", publishedAt: new Date() },
      "CONTENT_PUBLISHED",
      undefined,
      async (tx, { contentId, locale }) => {
        await tx.publicAletContentVersion.updateMany({
          where: { contentId, locale, status: "PUBLISHED" },
          data: { status: "SUPERSEDED" },
        });
      }
    );
    updateSearchIndexSoon();
    return published;
  },

  async withdraw(versionId: string, { reason, replacementKey }: { reason: string; replacementKey: string | null }, actor: StaffActor) {
    return transition(
      actor,
      versionId,
      ["APPROVED", "PUBLISHED", "SUPERSEDED"],
      { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawalReason: reason, replacementKey },
      "CONTENT_WITHDRAWN",
      reason,
      async (tx, { status, content }) => {
        // Earlier updates stay on a notice's timeline, so a wrong one must be
        // removable by itself. Nothing else shows its earlier versions.
        if (status === "SUPERSEDED" && content.kind !== "NOTICE") throw conflict("This version is superseded, so visitors can no longer see it");
        if (!replacementKey) return;
        const other = await tx.publicAletContent.findUnique({ where: { key: replacementKey }, select: { kind: true } });
        if (replacementKey === content.key || other?.kind !== content.kind) throw conflict("The replacement must be another item of the same kind");
      }
    );
  },

  async setSwitch(input: { key: string; disabled: boolean; reason: string }, actor: StaffActor) {
    // Stopping is for anyone on staff; turning back on is a release decision.
    if (!input.disabled) await assertPublisher(actor);
    return prisma.$transaction(async (tx) => {
      const values = { disabled: input.disabled, reason: input.reason, updatedByUserId: actor.userId };
      const row = await tx.publicAletSwitch.upsert({
        where: { key: input.key },
        create: { key: input.key, ...values },
        update: values,
      });
      await audit(tx, actor, input.disabled ? "SWITCH_DISABLED" : "SWITCH_ENABLED", {
        contentKey: input.key,
        reason: input.reason,
      });
      return row;
    });
  },
};


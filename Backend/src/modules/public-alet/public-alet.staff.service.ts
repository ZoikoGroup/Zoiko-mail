import { Prisma, type PublicAletVersionStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { env } from "../../config/env.js";
import { CLAIM_TOPICS, DEFAULT_LOCALE, GUIDE_TOPICS, LINK_KEYS } from "./public-alet.catalog.js";
import type { CreateContentInput, WordingInput } from "./public-alet.schema.js";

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
async function assertPublisher(actor: StaffActor): Promise<void> {
  const user = await prisma.appUser.findUnique({
    where: { id: actor.userId },
    select: { platformRole: true, status: true },
  });
  if (user?.platformRole !== "SUPER_ADMIN" || user.status !== "ACTIVE") {
    throw forbidden("Only a super admin can approve or publish public content");
  }
}

function flatten(input: WordingInput): string {
  const b = input.body;
  return [input.title, input.summary, ...b.paragraphs, ...b.background, ...b.steps, b.warning ?? "", ...b.aliases]
    .filter(Boolean)
    .join("\n");
}

const wordingData = (input: WordingInput) => ({
  title: input.title,
  summary: input.summary,
  body: input.body as unknown as Prisma.InputJsonValue,
  searchText: flatten(input),
  evidence: input.evidence,
  expiresAt: input.expiresAt,
});

const versionView = {
  include: { content: { select: { key: true, kind: true, topic: true, displayRank: true } } },
} satisfies Prisma.PublicAletContentVersionDefaultArgs;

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
  before?: (tx: Tx, contentId: string, locale: string) => Promise<void>
) {
  return prisma.$transaction(async (tx) => {
    const version = await tx.publicAletContentVersion.findUnique({ where: { id: versionId }, ...versionView });
    if (!version) throw notFound();
    if (!from.includes(version.status)) {
      throw conflict(`This version is ${version.status.toLowerCase()}, so that is not possible now`);
    }
    await before?.(tx, version.contentId, version.locale);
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
    const [versions, switches, audits] = await Promise.all([
      prisma.publicAletContentVersion.findMany({
        ...versionView,
        orderBy: [{ content: { kind: "asc" } }, { content: { topic: "asc" } }, { content: { key: "asc" } }, { version: "desc" }],
        take: 500,
      }),
      prisma.publicAletSwitch.findMany({ orderBy: { key: "asc" } }),
      prisma.publicAletAuditEvent.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    return {
      enabledInSettings: env.PUBLIC_ALET_ENABLED,
      versions,
      switches,
      audits,
      topics: { GUIDE: GUIDE_TOPICS, CLAIM: CLAIM_TOPICS },
      linkKeys: LINK_KEYS,
    };
  },

  async create(input: CreateContentInput, actor: StaffActor) {
    const { key, kind, topic, displayRank, ...wording } = input;
    try {
      return await prisma.$transaction(async (tx) => {
        const content = await tx.publicAletContent.create({ data: { key, kind, topic, displayRank } });
        const version = await tx.publicAletContentVersion.create({
          data: { contentId: content.id, version: 1, locale: DEFAULT_LOCALE, createdByUserId: actor.userId, ...wordingData(wording) },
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
      const version = await tx.publicAletContentVersion.create({
        data: { contentId: source.contentId, version: next, locale: source.locale, createdByUserId: actor.userId, ...wordingData(input) },
        ...versionView,
      });
      await audit(tx, actor, "CONTENT_DRAFTED", { contentKey: source.content.key, version: next });
      return version;
    });
  },

  /** The editor becomes the author, so they cannot approve their own edit. */
  async editDraft(versionId: string, input: WordingInput, actor: StaffActor) {
    return transition(actor, versionId, ["DRAFT"], { ...wordingData(input), createdByUserId: actor.userId }, "CONTENT_EDITED");
  },

  async submit(versionId: string, actor: StaffActor) {
    return transition(actor, versionId, ["DRAFT"], { status: "REVIEW", submittedByUserId: actor.userId }, "CONTENT_SUBMITTED");
  },

  async sendBack(versionId: string, reason: string, actor: StaffActor) {
    return transition(actor, versionId, ["REVIEW"], { status: "DRAFT", submittedByUserId: null }, "CONTENT_SENT_BACK", reason);
  },

  async approve(versionId: string, actor: StaffActor) {
    await assertPublisher(actor);
    const version = await prisma.publicAletContentVersion.findUnique({
      where: { id: versionId },
      select: { createdByUserId: true, submittedByUserId: true, expiresAt: true },
    });
    if (!version) throw notFound();
    if (version.createdByUserId === actor.userId || version.submittedByUserId === actor.userId) {
      throw forbidden("Someone other than the author or submitter must approve this");
    }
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
    return transition(
      actor,
      versionId,
      ["APPROVED"],
      { status: "PUBLISHED", publishedAt: new Date() },
      "CONTENT_PUBLISHED",
      undefined,
      async (tx, contentId, locale) => {
        await tx.publicAletContentVersion.updateMany({
          where: { contentId, locale, status: "PUBLISHED" },
          data: { status: "SUPERSEDED" },
        });
      }
    );
  },

  async withdraw(versionId: string, reason: string, actor: StaffActor) {
    return transition(
      actor,
      versionId,
      ["APPROVED", "PUBLISHED"],
      { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawalReason: reason },
      "CONTENT_WITHDRAWN",
      reason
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


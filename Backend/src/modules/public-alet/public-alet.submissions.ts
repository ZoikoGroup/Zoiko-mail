import { createHash, createHmac, randomInt } from "node:crypto";
import type { Prisma, PublicAletSubmissionKind } from "@prisma/client";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { SystemMailer } from "../../common/mailer/system-mailer.js";
import { encrypt } from "../../common/utils/encryption.js";
import { FORMS, REPORT_REASONS, reviewedHere, type FormKind } from "./public-alet.catalog.js";
import type { RatingInput, ReportInput, RequestInput, Subject, SubmitInput } from "./public-alet.schema.js";
import { guestSessions } from "./public-alet.sessions.js";
import { readAnswerRef, sign } from "./public-alet.signing.js";

/** Most things one guest session can submit. */
const PER_SESSION = 10;
const PREFIX: Record<PublicAletSubmissionKind, string> = {
  SUPPORT: "SUP",
  SECURITY: "SEC",
  SALES: "SAL",
  PRIVACY: "PRV",
  REPORT: "RPT",
};
// No 0/O or 1/I, because people read references out loud.
const LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const newReference = (kind: PublicAletSubmissionKind) =>
  `ZM-${PREFIX[kind]}-${Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join("")}`;

const mailer = new SystemMailer();

const changed = () =>
  new AppError("The form has changed since it was reviewed. Review it again.", 409, ErrorCodes.CONFLICT, { reason: "REVIEW_CHANGED" });
const unknownSubject = () => new AppError("That answer can't be found.", 404, ErrorCodes.NOT_FOUND, { reason: "SUBJECT_UNKNOWN" });

/** Changes whenever what a visitor would be agreeing to changes. */
function formVersion(kind: FormKind): string {
  return createHash("sha256")
    .update(JSON.stringify([FORMS[kind], recipient(kind), env.PUBLIC_ALET_NOTICE_VERSION, env.PUBLIC_ALET_MARKETING_OPT_IN]))
    .digest("hex")
    .slice(0, 16);
}

/** Changes with the reasons or the notice shown beside them. */
const reportVersion = () =>
  createHash("sha256")
    .update(JSON.stringify([REPORT_REASONS, env.PUBLIC_ALET_NOTICE_VERSION]))
    .digest("hex")
    .slice(0, 16);

function recipient(kind: PublicAletSubmissionKind): string {
  const own = kind === "SALES" ? env.PUBLIC_ALET_SALES_EMAIL : kind === "PRIVACY" ? env.PUBLIC_ALET_PRIVACY_EMAIL : undefined;
  return own ?? env.PUBLIC_ALET_SUPPORT_EMAIL;
}

/** Everything a visitor can send needs a session, a notice, a key and a period. */
export const canStore = () =>
  guestSessions.enabled() && Boolean(env.PUBLIC_ALET_NOTICE_VERSION && env.PUBLIC_ALET_RECORD_DAYS && env.ENCRYPTION_KEY);

const formOpen = (kind: FormKind, off: Set<string>) =>
  canStore() && env.PUBLIC_ALET_FORMS.includes(kind) && !off.has(`form:${kind.toLowerCase()}`) &&
  // Without its own address a sales request would reach the wrong team.
  (kind !== "SALES" || Boolean(env.PUBLIC_ALET_SALES_EMAIL));

const feedbackOpen = (off: Set<string>) => canStore() && env.PUBLIC_ALET_FEEDBACK_ENABLED && !off.has("feedback");

async function switchedOff(db: Prisma.TransactionClient = prisma): Promise<Set<string>> {
  const rows = await db.publicAletSwitch.findMany({ where: { disabled: true }, select: { key: true } });
  return new Set(rows.map((r) => r.key));
}

async function assertForm(kind: FormKind, db?: Prisma.TransactionClient): Promise<void> {
  if (formOpen(kind, await switchedOff(db))) return;
  throw new AppError("This contact option is not currently available.", 409, ErrorCodes.CONFLICT, { reason: "FORM_UNAVAILABLE" });
}

async function assertFeedback(db?: Prisma.TransactionClient): Promise<void> {
  if (feedbackOpen(await switchedOff(db))) return;
  throw new AppError("Feedback is not currently available.", 409, ErrorCodes.CONFLICT, { reason: "FORM_UNAVAILABLE" });
}

/** The reviewed details, tied to this session, form and notice. */
const reviewToken = (token: string, input: RequestInput) => sign("review", token, JSON.stringify([formVersion(input.kind), input]));

/** Which published versions something was about, once it is shown to be real. */
async function contentRefs(token: string, subject: Subject): Promise<{ refs: string[]; ai: boolean; digest?: string }> {
  if (subject.type === "answer") {
    const answer = readAnswerRef(token, subject.ref);
    if (!answer) throw unknownSubject();
    return { refs: answer.sources, ai: true, digest: answer.digest };
  }
  const known = await prisma.publicAletContentVersion.count({
    where: { ...reviewedHere(), version: subject.version, publishedAt: { not: null }, content: { key: subject.key } },
  });
  if (!known) throw unknownSubject();
  return { refs: [`${subject.key}@${subject.version}`], ai: false };
}

/** The plans a sales request names, as they are published now. */
async function plansNamed(refs: string[], db: Prisma.TransactionClient = prisma): Promise<string[]> {
  if (refs.length === 0) return [];
  const now = new Date();
  const rows = await db.publicAletContentVersion.findMany({
    where: {
      ...reviewedHere(),
      status: "PUBLISHED",
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      content: { kind: "PLAN", key: { in: refs.map((r) => r.split("@")[0]!) } },
    },
    select: { title: true, version: true, body: true, content: { select: { key: true } } },
  });
  return refs.map((ref) => {
    const row = rows.find((r) => `${r.content.key}@${r.version}` === ref);
    if (!row) throw new AppError("The published plans have changed. Look at them again.", 409, ErrorCodes.CONFLICT, { reason: "PLANS_CHANGED" });
    const { market, interval } = row.body as { market: string; interval: string };
    return `${row.title} (${market}, ${interval === "YEAR" ? "yearly" : "monthly"})`;
  });
}

/** Tells the team something is waiting. Never what it says or who sent it. */
function notify(kind: PublicAletSubmissionKind, reference: string): void {
  void mailer
    .send({
      to: recipient(kind),
      subject: `Public chatbot: ${reference} is waiting`,
      text: `${reference} was received from the public chatbot. Open Public Chatbot in the staff console to read it. Details are not included in this email.`,
    })
    .catch(() => logger.error({ reference }, "Public chatbot: the team could not be told about a request"));
}

interface Row {
  kind: PublicAletSubmissionKind;
  category: string;
  details: Prisma.InputJsonObject;
  priority: number;
  restricted: boolean;
  contentRefs?: string[];
  formVersion: string;
  marketingOptIn?: boolean;
}

async function save(tx: Prisma.TransactionClient, sessionToken: string, requestId: string | undefined, { details, ...row }: Row) {
  if ((await tx.publicAletAction.count({ where: { session: { tokenHash: guestSessions.hash(sessionToken) } } })) >= PER_SESSION) {
    throw new AppError("This chat has sent as many requests as it can.", 429, ErrorCodes.PUBLIC_RATE_LIMIT, { reason: "SUBMIT_LIMIT" });
  }
  // Today's total of this kind, so a flood from many addresses cannot fill
  // the inbox, and one of reports does not stop privacy requests.
  const today = await tx.publicAletSubmission.count({ where: { kind: row.kind, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
  if (today >= env.PUBLIC_ALET_SUBMIT_DAILY_LIMIT) {
    logger.warn({ today, kind: row.kind }, "Public chatbot: the daily limit for requests was reached");
    throw new AppError("Requests can't be accepted right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE, { reason: "NOT_ACCEPTED" });
  }
  const reference = newReference(row.kind);
  await tx.publicAletSubmission.create({
    data: { ...row, reference, details: encrypt(JSON.stringify(details)), noticeVersion: env.PUBLIC_ALET_NOTICE_VERSION! },
  });
  // Joins the reference to the API request it came from. Nothing about who sent it.
  await tx.publicAletAuditEvent.create({
    data: { eventType: "REQUEST_RECEIVED", contentKey: reference, requestId: requestId ?? null, reason: `form ${row.formVersion}, notice ${env.PUBLIC_ALET_NOTICE_VERSION}` },
  });
  return { reference };
}

/** A note that speaks of harm, leaked data or a break-in goes to the restricted queue first. */
const SERIOUS = /\b(?:leak(?:ed|s|ing)?|breach(?:ed)?|hack(?:ed|er|ers)?|phish\w*|scam\w*|passwords?|stolen|someone else['’]?s|another (?:person|customer|company)['’]?s?|personal (?:data|information)|private (?:data|information|e-?mails?)|credit card|unsafe|dangerous|threat\w*|abus\w+|malware|virus)\b/i;

export const publicAletSubmissions = {
  /** What the chat window may offer. Forms that are off are simply absent. */
  offered(off: Set<string>) {
    return {
      feedback: feedbackOpen(off),
      reportReasons: feedbackOpen(off) ? REPORT_REASONS.map(({ id, label }) => ({ id, label })) : [],
      reportVersion: feedbackOpen(off) ? reportVersion() : null,
      forms: (Object.keys(FORMS) as FormKind[])
        .filter((kind) => formOpen(kind, off))
        .map((kind) => ({
          kind,
          ...FORMS[kind],
          marketing: env.PUBLIC_ALET_MARKETING_OPT_IN ? FORMS[kind].marketing : null,
          recipient: recipient(kind),
        })),
    };
  },

  /** Checks the details and says exactly what would be sent. Saves nothing. */
  async preview(token: string | undefined, input: RequestInput) {
    await assertForm(input.kind);
    await guestSessions.use(token, async () => undefined);
    return {
      input,
      about: await plansNamed(input.about),
      recipient: recipient(input.kind),
      consent: FORMS[input.kind].consent,
      noticeVersion: env.PUBLIC_ALET_NOTICE_VERSION!,
      reviewToken: reviewToken(token!, input),
    };
  },

  async submit(token: string | undefined, key: string, requestId: string | undefined, { reviewToken: reviewed, marketingOptIn, request }: SubmitInput) {
    const { kind, category, about, ...details } = request;
    const { receipt, repeated } = await guestSessions.once({ token, action: "request", key, input: { request, marketingOptIn } }, async (tx) => {
      // Inside, so that a repeat of something already saved gets its receipt
      // even when the form has changed or closed since.
      await assertForm(kind, tx);
      if (reviewed !== reviewToken(token!, request)) throw changed();
      return save(tx, token!, requestId, {
        kind,
        category,
        details: { ...details, ...(about.length ? { plans: await plansNamed(about, tx) } : {}) },
        contentRefs: about,
        priority: 1,
        restricted: kind === "PRIVACY",
        formVersion: formVersion(kind),
        marketingOptIn: marketingOptIn && FORMS[kind].marketing !== null && env.PUBLIC_ALET_MARKETING_OPT_IN,
      });
    });
    if (!repeated) notify(kind, receipt.reference);
    return receipt;
  },

  async report(token: string | undefined, key: string, requestId: string | undefined, input: ReportInput) {
    const { subject, category, note, excerpt } = input;
    const { receipt, repeated } = await guestSessions.once({ token, action: "report", key, input: { ...input } }, async (tx) => {
      await assertFeedback(tx);
      if (input.reportVersion !== reportVersion()) throw changed();
      const about = await contentRefs(token!, subject);
      // Only the answer being reported can be attached, and only as it was.
      if (excerpt && about.digest !== answerDigest(excerpt.question, excerpt.answer)) throw unknownSubject();
      const reason = REPORT_REASONS.find((r) => r.id === category)!;
      return save(tx, token!, requestId, {
        kind: "REPORT",
        category,
        details: { note, excerpt, writtenByAi: about.ai },
        // What was written can make it more urgent than the reason that was picked.
        priority: SERIOUS.test(note ?? "") ? 0 : reason.priority,
        restricted: reason.restricted || SERIOUS.test(note ?? ""),
        contentRefs: about.refs,
        formVersion: reportVersion(),
      });
    });
    if (!repeated) notify("REPORT", receipt.reference);
    return receipt;
  },

  /**
   * One rating per session and answer, changed rather than added to. The
   * stored value is keyed with the visitor's own token, which is not kept, so
   * a rating cannot be traced back to a session.
   */
  async rate(token: string | undefined, { subject, helpful }: RatingInput) {
    await assertFeedback();
    await guestSessions.use(token, async (tx) => {
      const about = await contentRefs(token!, subject);
      const raterHash = createHmac("sha256", token!).update(JSON.stringify(subject)).digest("hex");
      await tx.publicAletRating.upsert({
        where: { raterHash },
        create: { raterHash, helpful, writtenByAi: about.ai, contentRefs: about.refs },
        update: { helpful },
      });
    });
    return { helpful };
  },

  /** Deletes finished requests and old ratings once the period Privacy set has passed. */
  async deleteOld(): Promise<number> {
    // Totals of use are compared year on year, and then go.
    await prisma.publicAletCount.deleteMany({ where: { day: { lt: new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10) } } });
    const days = env.PUBLIC_ALET_RECORD_DAYS;
    if (!days) return 0;
    const before = new Date(Date.now() - days * 86_400_000);
    await prisma.publicAletRating.deleteMany({ where: { createdAt: { lt: before } } });
    return prisma.$transaction(async (tx) => {
      const { count } = await tx.publicAletSubmission.deleteMany({ where: { status: "CLOSED", closedAt: { lt: before } } });
      // How many and why, never which.
      if (count) await tx.publicAletAuditEvent.create({ data: { eventType: "REQUEST_EXPIRED", reason: `${count} closed more than ${days} days ago` } });
      return count;
    });
  },
};

export const answerDigest = (question: string, answer: string) =>
  createHash("sha256").update(JSON.stringify([question, answer])).digest("base64url");

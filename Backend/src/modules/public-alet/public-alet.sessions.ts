import { createHash, createHmac, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { countsOn } from "./public-alet.catalog.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";

export const SESSION_HEADER = "x-alet-session";
const TOKEN = /^pa_[A-Za-z0-9_-]{43}$/;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Only the hash is stored, so a copy of the table opens nobody's session. */
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const ended = () => new AppError("This chat session has ended. Start a new one.", 401, ErrorCodes.GUEST_SESSION_ENDED);

type Tx = Prisma.TransactionClient;

export interface GuestSession {
  id: string;
  /** Questions already put to the AI in this session. */
  questions: number;
}

/**
 * Finds the session and holds it until the transaction finishes. Everything
 * a visitor submits passes through here, so two copies of one request take
 * turns, and ending the session waits for a submission already under way.
 */
async function lockSession(tx: Tx, token: string | undefined): Promise<GuestSession> {
  if (!token || !TOKEN.test(token)) throw ended();
  // The expiry is compared here, not in SQL: the column has no time zone, so
  // the database would read "now" in whatever zone it happens to be set to.
  const [row] = await tx.$queryRaw<Array<GuestSession & { expires_at: Date }>>`
    SELECT id, questions, expires_at FROM public_alet_sessions WHERE token_hash = ${hashToken(token)} FOR UPDATE`;
  if (!row || row.expires_at <= new Date()) throw ended();
  return { id: row.id, questions: row.questions };
}

export interface OnceInput {
  token: string | undefined;
  /** What is being done, for example "support-request". */
  action: string;
  /** Made by the visitor's browser and reused for every retry. */
  key: string;
  /** The validated request. Compared, never stored. */
  input: Prisma.InputJsonObject;
}

export const guestSessions = {
  enabled: () => env.PUBLIC_ALET_SESSION_MINUTES !== undefined,

  hash: hashToken,

  /** For work that is safe to repeat and only needs a live session. */
  async use<T>(token: string | undefined, work: (tx: Tx, session: GuestSession) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => work(tx, await lockSession(tx, token)));
  },

  /**
   * Counts one question towards today's limit, or refuses. A single statement,
   * so questions arriving together cannot pass the limit between them.
   */
  async countToday(limit: number): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    const counted = await prisma.$queryRaw<unknown[]>`
      INSERT INTO public_alet_usage (day, questions) SELECT ${day}, 1 WHERE ${limit}::int > 0
      ON CONFLICT (day) DO UPDATE SET questions = public_alet_usage.questions + 1
        WHERE public_alet_usage.questions < ${limit}::int
      RETURNING questions`;
    if (counted.length === 0) {
      throw new AppError("AI answers have reached today's limit.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE, { reason: "AI_UNAVAILABLE" });
    }
  },

  /** Adds one to the day's total for something that happened. */
  async count(event: string): Promise<void> {
    if (!countsOn()) return;
    const day = new Date().toISOString().slice(0, 10);
    await prisma.$executeRaw`
      INSERT INTO public_alet_counts (day, event, total) VALUES (${day}, ${event}, 1)
      ON CONFLICT (day, event) DO UPDATE SET total = public_alet_counts.total + 1`;
  },

  async start(locale: string): Promise<{ token: string; expiresAt: Date }> {
    const minutes = env.PUBLIC_ALET_SESSION_MINUTES;
    if (minutes === undefined) {
      throw new AppError("Guest sessions are not available.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE);
    }
    const now = Date.now();
    const token = `pa_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(now + minutes * 60_000);
    await prisma.publicAletSession.create({ data: { tokenHash: hashToken(token), locale, expiresAt } });
    return { token, expiresAt };
  },

  /** Deletes the session and its receipts. Repeating it is harmless. */
  async end(token: string | undefined): Promise<void> {
    if (!token || !TOKEN.test(token)) return;
    await prisma.publicAletSession.deleteMany({ where: { tokenHash: hashToken(token) } });
  },

  /** Expired sessions already open nothing; this removes their rows. */
  async deleteExpired(): Promise<number> {
    return (await prisma.publicAletSession.deleteMany({ where: { expiresAt: { lte: new Date() } } })).count;
  },

  /**
   * Does something for a visitor exactly once, however often it is sent.
   *
   * `work` must do all its writing through `tx`: the result and the receipt
   * are then saved together or not at all. A repeat gets the first receipt.
   * The same key with different contents is refused, because returning the
   * old receipt would say that the new contents had been saved.
   */
  async once<T extends Prisma.InputJsonObject>(
    request: OnceInput,
    work: (tx: Tx) => Promise<T>
  ): Promise<{ receipt: T; repeated: boolean }> {
    if (!KEY.test(request.key)) {
      throw new AppError("A valid request key is required.", 400, ErrorCodes.VALIDATION_ERROR);
    }
    return prisma.$transaction(async (tx) => {
      const { id: sessionId } = await lockSession(tx, request.token);
      // Keyed with the visitor's own token, which is not stored, so the hash
      // cannot be used to test guesses about what they wrote.
      const inputHash = createHmac("sha256", request.token!)
        .update(JSON.stringify([request.action, request.input]))
        .digest("hex");
      const earlier = await tx.publicAletAction.findUnique({ where: { sessionId_key: { sessionId, key: request.key } } });
      if (earlier) {
        if (earlier.inputHash !== inputHash) {
          throw new AppError("This request was already sent with different details.", 409, ErrorCodes.IDEMPOTENCY_PAYLOAD_MISMATCH);
        }
        return { receipt: earlier.receipt as T, repeated: true };
      }
      const receipt = await work(tx);
      await tx.publicAletAction.create({
        data: { sessionId, action: request.action, key: request.key, inputHash, receipt },
      });
      return { receipt, repeated: false };
    });
  },

  /**
   * Whether a request was saved, for a visitor whose connection failed before
   * the answer arrived. Waits for a copy still being saved, so "not saved" is
   * never said about one that is about to succeed.
   */
  async outcome(token: string | undefined, key: string): Promise<{ saved: boolean; receipt: Prisma.JsonValue; progress: string | null }> {
    if (!KEY.test(key)) throw new AppError("A valid request key is required.", 400, ErrorCodes.VALIDATION_ERROR);
    return prisma.$transaction(async (tx) => {
      const { id: sessionId } = await lockSession(tx, token);
      const row = await tx.publicAletAction.findUnique({ where: { sessionId_key: { sessionId, key } } });
      const reference = (row?.receipt as { reference?: string } | null | undefined)?.reference;
      // Only for whoever sent it, while their chat is open: how far it has got, and nothing else.
      const sent = reference ? await tx.publicAletSubmission.findUnique({ where: { reference }, select: { status: true } }) : null;
      return { saved: row !== null, receipt: row?.receipt ?? null, progress: sent?.status ?? null };
    });
  },
};

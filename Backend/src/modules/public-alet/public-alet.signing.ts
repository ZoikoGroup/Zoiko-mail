import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";

/** Signs something for one guest session, so another session cannot use it. */
export function sign(purpose: string, sessionToken: string, value: string): string {
  return createHmac("sha256", `public-alet:${env.JWT_ACCESS_SECRET}`)
    .update(JSON.stringify([purpose, sessionToken, value]))
    .digest("base64url");
}

export interface AnswerRef {
  /** The versions the answer came from, as key@version. */
  sources: string[];
  /** Hash of the question and answer, to check an excerpt sent in a report. */
  digest: string;
}

/**
 * Proof that an answer was given to this session. It carries what a rating or
 * report needs, so that neither questions nor answers have to be stored.
 */
export function makeAnswerRef(sessionToken: string, answer: AnswerRef): string {
  // The leading letter keeps it from looking like a sign-in token, which the
  // check for pasted secrets refuses.
  const value = `r${Buffer.from(JSON.stringify(answer)).toString("base64url")}`;
  return `${value}.${sign("answer", sessionToken, value)}`;
}

export function readAnswerRef(sessionToken: string, ref: string): AnswerRef | null {
  const [value, signature] = ref.split(".");
  if (!value || !signature) return null;
  const expected = Buffer.from(sign("answer", sessionToken, value));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return JSON.parse(Buffer.from(value.slice(1), "base64url").toString("utf8")) as AnswerRef;
}

import { z } from "zod";
import { CLAIM_TOPIC_IDS, GUIDE_TOPIC_IDS, LINK_KEYS } from "./public-alet.catalog.js";

/** Control and text-direction characters can disguise what is displayed. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS_ALL = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export const contentKeySchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);

export const keyParamsSchema = z.object({ key: contentKeySchema }).strict();
export const linkParamsSchema = z.object({ key: z.enum(LINK_KEYS) }).strict();

// strict() on every public body: a caller who adds tenantId, role or
// mailboxId is refused rather than quietly ignored.
export const searchSchema = z
  .object({
    query: z
      .string()
      .max(200)
      .transform((v) => v.replace(UNSAFE_CHARACTERS_ALL, " ").replace(/\s+/g, " ").trim())
      .pipe(z.string().min(2, "Type at least two characters")),
    topic: z.enum(GUIDE_TOPIC_IDS as [string, ...string[]]).optional(),
    page: z.number().int().min(1).max(20).default(1),
  })
  .strict();

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !UNSAFE_CHARACTERS.test(v), "Contains hidden control characters")
    .refine((v) => !/<\/?[a-z][^>]*>/i.test(v), "HTML is not allowed; write plain text")
    .refine((v) => !/\bhttps?:\/\//i.test(v), "Do not type web addresses; choose a link instead");

export const contentBodySchema = z
  .object({
    paragraphs: z.array(line(1200)).max(12).default([]),
    /** General education, shown apart from what Zoiko Mail itself does. */
    background: z.array(line(1200)).max(6).default([]),
    steps: z.array(line(600)).max(20).default([]),
    warning: line(600).nullable().default(null),
    linkKeys: z.array(z.enum(LINK_KEYS)).max(4).default([]),
    /** Other words people search for. */
    aliases: z.array(line(60)).max(30).default([]),
  })
  .strict()
  .refine((b) => b.paragraphs.length + b.steps.length > 0, "Add at least one paragraph or step");
export type ContentBody = z.infer<typeof contentBodySchema>;

const wording = {
  title: line(140),
  summary: line(300),
  body: contentBodySchema,
  evidence: z.string().trim().min(10, "Say where these facts come from").max(2000),
  expiresAt: z.coerce.date().nullable().default(null),
};

export const createContentSchema = z
  .object({
    key: contentKeySchema,
    kind: z.enum(["GUIDE", "CLAIM"]),
    topic: z.string(),
    displayRank: z.number().int().min(0).max(1000).default(100),
    ...wording,
  })
  .strict()
  .superRefine((v, ctx) => {
    const topics = v.kind === "GUIDE" ? GUIDE_TOPIC_IDS : CLAIM_TOPIC_IDS;
    if (!topics.includes(v.topic)) ctx.addIssue({ code: "custom", path: ["topic"], message: "Unknown topic" });
  });
export type CreateContentInput = z.infer<typeof createContentSchema>;

export const wordingSchema = z.object(wording).strict();
export type WordingInput = z.infer<typeof wordingSchema>;

export const versionParamsSchema = z.object({ versionId: z.string().uuid() }).strict();
export const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();
export const switchSchema = z
  .object({
    key: z.union([z.literal("chat"), z.enum(LINK_KEYS.map((k) => `link:${k}`) as [string, ...string[]])]),
    disabled: z.boolean(),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

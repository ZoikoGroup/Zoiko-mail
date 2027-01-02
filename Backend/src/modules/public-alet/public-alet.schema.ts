import { z } from "zod";
import {
  CAPABILITY_IDS,
  COMPONENTS,
  DEFAULT_LOCALE,
  FEATURE_SWITCHES,
  FORMS,
  FORM_KINDS,
  GUIDE_TOPIC_IDS,
  LINK_KEYS,
  PROVIDERS,
  PUBLIC_LOCALES,
  REPORT_REASONS,
  RESULTS,
  TEAM_SIZES,
  TOPICS,
  USAGE_EVENTS,
  type ContentKind,
  type FormField,
} from "./public-alet.catalog.js";
import { looksLikeSecret } from "./secret-screen.js";

/** Control and text-direction characters can disguise what is displayed. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS_KEEP_LINES = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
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

/** Only a reviewed language can be chosen, whatever the caller sends. */
export const startSessionSchema = z
  .object({ locale: z.enum(PUBLIC_LOCALES.map((l) => l.tag) as [string, ...string[]]).default(DEFAULT_LOCALE) })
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
    /** Which plan, region or edition a trust statement is limited to. */
    appliesTo: line(200).nullable().default(null),
    /**
     * RESTRICTED: exists but is shared only on request; say no more than that.
     * NOT_APPLICABLE: somebody responsible has said it does not apply.
     */
    standing: z.enum(["CONFIRMED", "RESTRICTED", "NOT_APPLICABLE"]).default("CONFIRMED"),
  })
  .strict()
  .refine((b) => b.paragraphs.length + b.steps.length > 0, "Add at least one paragraph or step");
export type ContentBody = z.infer<typeof contentBodySchema>;

const ids = (items: ReadonlyArray<{ id: string }>) => z.enum(items.map((i) => i.id) as [string, ...string[]]);
const instant = z.string().datetime({ offset: true });

/** A price is written by a person here and only ever copied, never computed. */
export const planBodySchema = z
  .object({
    /** Country or region code, such as US or EU. */
    market: z.string().regex(/^[A-Z]{2}$/, "Use a two-letter code such as US"),
    currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter code such as USD"),
    interval: z.enum(["MONTH", "YEAR"]),
    unit: z.enum(["USER", "MAILBOX", "ORGANIZATION"]),
    /** Null means "Contact sales". It is never shown as free. */
    amount: z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/, "Write the price as 12.50").nullable(),
    taxNote: line(300).nullable().default(null),
    effectiveAt: instant,
    features: z
      .array(
        z
          .object({ name: line(100), state: z.enum(["INCLUDED", "CONDITIONAL", "EXCLUDED", "UNAVAILABLE"]), note: line(200).nullable().default(null) })
          .strict()
          .refine((f) => f.state !== "CONDITIONAL" || f.note, "Say what the condition is")
      )
      .max(40)
      .default([]),
    /** Minimum term, renewal, who can buy it, limits: approved short lines. */
    terms: z.array(line(200)).max(8).default([]),
  })
  .strict()
  .refine((p) => p.amount === null || p.taxNote, { path: ["taxNote"], message: "Say whether tax is included in the price" })
  .refine((p) => p.amount === null || Number(p.amount) > 0 || p.terms.length > 0, { path: ["terms"], message: "A price of zero needs its conditions" });
export type PlanBody = z.infer<typeof planBodySchema>;

export const capabilityBodySchema = z
  .object({ provider: ids(PROVIDERS), state: z.enum(["AVAILABLE", "LIMITED", "NOT_SUPPORTED"]), caveats: z.array(line(300)).max(8).default([]) })
  .strict()
  .refine((c) => c.state !== "LIMITED" || c.caveats.length, { path: ["caveats"], message: "Say what the limits are" });
export type CapabilityBody = z.infer<typeof capabilityBodySchema>;

export const NOTICE_STATES: Record<string, string[]> = {
  incident: ["INVESTIGATING", "IDENTIFIED", "MONITORING", "RESOLVED"],
  maintenance: ["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"],
  /** News that is neither a fault nor planned work. */
  information: ["CURRENT", "ENDED"],
};
export const noticeBodySchema = z
  .object({
    state: z.enum(Object.values(NOTICE_STATES).flat() as [string, ...string[]]),
    components: z.array(ids(COMPONENTS)).min(1).max(COMPONENTS.length),
    update: line(1200),
    /** Where it applies, in approved words. Without it, no region is claimed. */
    region: line(200).nullable().default(null),
    startsAt: instant,
    endsAt: instant.nullable().default(null),
    /** Only an estimate the incident team approved. */
    estimatedAt: instant.nullable().default(null),
    /** When the team has said it will publish again. */
    nextUpdateAt: instant.nullable().default(null),
  })
  .strict()
  .refine((n) => !n.endsAt || new Date(n.endsAt) > new Date(n.startsAt), { path: ["endsAt"], message: "Must be after the start" });
export type NoticeBody = z.infer<typeof noticeBodySchema>;

export const healthBodySchema = z
  .object({
    components: z
      .array(
        z.object({ id: ids(COMPONENTS), state: z.enum(["OPERATIONAL", "DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE", "MAINTENANCE", "NOT_OFFERED"]) }).strict()
      )
      .min(1)
      .refine((all) => new Set(all.map((c) => c.id)).size === all.length, "Each part once only"),
  })
  .strict();
export type HealthBody = z.infer<typeof healthBodySchema>;

type AnyBody = ContentBody | PlanBody | CapabilityBody | NoticeBody | HealthBody;
const BODIES: Record<ContentKind, z.ZodType<AnyBody>> = {
  GUIDE: contentBodySchema,
  CLAIM: contentBodySchema,
  PLAN: planBodySchema,
  CAPABILITY: capabilityBodySchema,
  NOTICE: noticeBodySchema,
  HEALTH: healthBodySchema,
};
/** Longest that a statement about current service may stand unrefreshed. */
const LONGEST_DAYS: Partial<Record<ContentKind, number>> = { HEALTH: 1, NOTICE: 60 };

/** The rules that depend on what sort of item it is. Throws a ZodError. */
export function checkedBody(item: { kind: ContentKind; key: string; topic: string; body: unknown; expiresAt: Date | null }): AnyBody {
  return z
    .unknown()
    .transform((_v, ctx): AnyBody => {
      const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (!TOPICS[item.kind].some((t) => t.id === item.topic)) issue("topic", "Unknown topic");
      const days = LONGEST_DAYS[item.kind];
      if (days && (!item.expiresAt || item.expiresAt.getTime() > Date.now() + days * 86_400_000)) {
        issue("expiresAt", `Set an expiry within ${days === 1 ? "24 hours" : `${days} days`}, so an old status is never shown as current`);
      }
      if (item.kind === "HEALTH" && item.key !== "service-health") issue("key", "Use the key service-health");
      const parsed = BODIES[item.kind].safeParse(item.body);
      if (!parsed.success) {
        for (const i of parsed.error.issues) ctx.addIssue({ code: "custom", path: ["body", ...i.path], message: i.message });
        return z.NEVER;
      }
      const body = parsed.data;
      if (item.kind === "CAPABILITY" && item.key !== `${item.topic}-${(body as CapabilityBody).provider}`) {
        issue("key", `Use the key ${item.topic}-${(body as CapabilityBody).provider}, so there is one answer for each provider`);
      }
      if (item.kind === "NOTICE" && !NOTICE_STATES[item.topic]?.includes((body as NoticeBody).state)) issue("body.state", "That state belongs to the other type");
      if (item.kind === "NOTICE" && item.topic === "maintenance" && !(body as NoticeBody).endsAt) issue("body.endsAt", "Give the end of the window");
      return body;
    })
    .parse(null);
}

const wording = {
  title: line(140),
  summary: line(300),
  /** Checked against the kind of item by checkedBody(). */
  body: z.record(z.string(), z.unknown()),
  evidence: z.string().trim().min(10, "Say where these facts come from").max(2000),
  owner: z.string().trim().min(2).max(120).nullable().default(null),
  requires: z.enum(CAPABILITY_IDS as [string, ...string[]]).nullable().default(null),
  expiresAt: z.coerce.date().nullable().default(null),
};

export const createContentSchema = z
  .object({
    key: contentKeySchema,
    kind: z.enum(Object.keys(TOPICS) as [ContentKind, ...ContentKind[]]),
    topic: z.string(),
    displayRank: z.number().int().min(0).max(1000).default(100),
    ...wording,
  })
  .strict()
  .transform((v, ctx) => {
    try {
      return { ...v, body: checkedBody(v) };
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      for (const i of error.issues) ctx.addIssue({ code: "custom", path: [...i.path], message: i.message });
      return z.NEVER;
    }
  });
export type CreateContentInput = z.infer<typeof createContentSchema>;

export const wordingSchema = z.object(wording).strict();
export type WordingInput = z.infer<typeof wordingSchema>;

export const versionParamsSchema = z.object({ versionId: z.string().uuid() }).strict();
export const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();
export const withdrawSchema = reasonSchema.extend({ replacementKey: contentKeySchema.nullable().default(null) }).strict();
export const switchSchema = z
  .object({
    key: z.enum([...FEATURE_SWITCHES, ...LINK_KEYS.map((k) => `link:${k}`)] as [string, ...string[]]),
    disabled: z.boolean(),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

/** What a visitor typed, tidied: hidden characters out, line breaks kept. */
const typed = (max: number) =>
  z
    .string()
    .max(max)
    .transform((v) =>
      v
        .replace(/\r\n?/g, "\n")
        .replace(UNSAFE_CHARACTERS_KEEP_LINES, " ")
        .replace(/[^\S\n]+/g, " ")
        .replace(/ ?\n ?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
    );
const oneLine = (max: number) => typed(max).refine((v) => !v.includes("\n"), "Use one line");
const blankIsNull = (v: string) => v || null;

export const questionSchema = z
  .object({ question: typed(2000).pipe(z.string().min(2, "Type at least two characters")),
    /** Set to ask about one guide only, as the visitor sees it. */
    guide: z.object({ key: contentKeySchema, version: z.number().int().positive() }).strict().nullable().default(null),
    /** The question before this one, so that "and for a second one?" makes sense. */
    earlier: typed(2000).nullable().default(null),
    /** Sent by the chat inside the mail app, which also helps with writing. */
    helper: z.boolean().default(false),
    /** The helper's last reply, so that "make it shorter" can be done. */
    draft: typed(4000).nullable().default(null),
  })
  .strict();
export type QuestionInput = z.infer<typeof questionSchema>;

/** One sentence of an answer, to be read aloud. Left empty, the voice only gets ready. */
export const speechSchema = z.object({ text: typed(400) }).strict();

const contentRef = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*@\d{1,6}$/).max(90);
export const refsSchema = z.object({ refs: z.array(contentRef).min(1).max(200) }).strict();

const requestFields = {
  name: oneLine(120).transform(blankIsNull).nullable().default(null),
  organization: oneLine(160).transform(blankIsNull).nullable().default(null),
  teamSize: z.enum(TEAM_SIZES).nullable().default(null),
  message: typed(2000).transform(blankIsNull).nullable().default(null),
};

/** The same check as in the chat window, so that neither refuses what the other took. */
const EMAIL = /^[\p{L}\p{N}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}!#$%&'*+/=?^_`{|}~-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]+|\p{L}{2,})$/iu;

export const requestSchema = z
  .object({ kind: z.enum(FORM_KINDS), category: z.string().max(40), email: oneLine(254).pipe(z.string().regex(EMAIL, "Enter a valid email address so the team can reply.")), ...requestFields,
    /** Plans the visitor was comparing, as key@version. */
    about: z.array(contentRef).max(3).default([]) })
  .strict()
  .superRefine((v, ctx) => {
    const form = FORMS[v.kind];
    if (!form.categories.some((c) => c.id === v.category)) ctx.addIssue({ code: "custom", path: ["category"], message: "Choose what this is about." });
    if (v.about.length && v.kind !== "SALES") ctx.addIssue({ code: "custom", path: ["about"], message: "This form does not ask for that." });
    for (const id of Object.keys(requestFields) as Exclude<FormField, "email">[]) {
      const field = form.fields.find((f) => f.id === id);
      if (!field && v[id] !== null) ctx.addIssue({ code: "custom", path: [id], message: "This form does not ask for that." });
      if (field?.required && !v[id]) ctx.addIssue({ code: "custom", path: [id], message: "This is needed to answer your request." });
    }
  });
export type RequestInput = z.infer<typeof requestSchema>;

/** Agreement is a literal: absent, false and "yes" are all refused. */
export const submitSchema = z
  .object({
    request: requestSchema,
    reviewToken: z.string().max(100),
    consent: z.literal(true),
    marketingOptIn: z.boolean(),
    /** A field people never see. Simple bots fill in everything. */
    leaveEmpty: z.literal("").default(""),
  })
  .strict();
export type SubmitInput = z.infer<typeof submitSchema>;

export const subjectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("guide"), key: contentKeySchema, version: z.number().int().positive() }).strict(),
  z.object({ type: z.literal("answer"), ref: z.string().max(1500).regex(/^[\w-]+\.[\w-]+$/) }).strict(),
]);
export type Subject = z.infer<typeof subjectSchema>;

export const ratingSchema = z.object({ subject: subjectSchema, helpful: z.boolean() }).strict();
export type RatingInput = z.infer<typeof ratingSchema>;

export const reportSchema = z
  .object({
    subject: subjectSchema,
    /** The reasons and notice the visitor was shown. */
    reportVersion: z.string().max(40),
    category: z.enum(REPORT_REASONS.map((r) => r.id) as [string, ...string[]]),
    note: typed(1000).transform(blankIsNull).nullable().default(null),
    /** Sent only when the visitor chose to include it. */
    excerpt: z.object({ question: typed(2000), answer: z.string().max(3000) }).strict().nullable().default(null),
  })
  .strict();
export type ReportInput = z.infer<typeof reportSchema>;

/** Made by this server and checked by signature. Random text can look like a key. */
const SIGNED = new Set(["reviewToken", "ref", "reportVersion"]);

/** Every piece of free text in a submission, wherever it is. */
export function containsSecret(value: unknown): boolean {
  if (typeof value === "string") return looksLikeSecret(value);
  return typeof value === "object" && value !== null && Object.entries(value).some(([key, v]) => !SIGNED.has(key) && containsSecret(v));
}

/** One thing that happened in the chat, by its name only. */
export const requestKeyParamsSchema = z.object({ key: z.string().uuid() }).strict();
export const usageSchema = z.object({ event: z.enum(USAGE_EVENTS) }).strict();

export const submissionParamsSchema = z.object({ submissionId: z.string().uuid() }).strict();
export const submissionQuerySchema = z.object({ status: z.enum(["NEW", "IN_PROGRESS", "CLOSED"]).optional(), page: z.coerce.number().int().min(1).max(1000).default(1) }).strict();
export const submissionUpdateSchema = z
  .object({ status: z.enum(["NEW", "IN_PROGRESS", "CLOSED"]), outcome: z.string().trim().max(500).optional(), result: z.enum(RESULTS).optional() })
  .strict()
  .refine((v) => v.status !== "CLOSED" || v.result !== undefined, { path: ["result"], message: "Choose what came of it" })
  .refine((v) => v.status !== "CLOSED" || (v.outcome?.length ?? 0) >= 5, { path: ["outcome"], message: "Say how it was resolved" });

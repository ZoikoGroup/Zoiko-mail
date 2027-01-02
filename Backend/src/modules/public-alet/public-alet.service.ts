import { createHash } from "node:crypto";
import { Prisma, type PublicAletContentKind } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import {
  CAPABILITIES,
  COMPONENTS,
  MOVE_GOALS,
  PROBLEM_ROUTES,
  PROVIDERS,
  RESTS_ON_RECORD,
  aiConfigured,
  capabilitiesOn,
  countsOn,
  goalReady,
  CLAIM_TOPICS,
  DEFAULT_LOCALE,
  GUIDE_TOPICS,
  ONBOARDING_ROUTES,
  PUBLIC_LOCALES,
  SCREENS,
  linkDestination,
  reviewedHere,
  voiceOn,
  writingHelpOn,
  type LinkKey,
} from "./public-alet.catalog.js";
import {
  capabilityBodySchema,
  contentBodySchema,
  healthBodySchema,
  noticeBodySchema,
  planBodySchema,
  type ContentBody,
} from "./public-alet.schema.js";
import { logger } from "../../config/logger.js";
import { embedder, likeExamples } from "./public-alet.embedding.js";
import { distance, guideAnswers, routeFor, spelled, type AnswerRoute } from "./public-alet.routing.js";
import { guestSessions } from "./public-alet.sessions.js";
import { hasClearVoice } from "./public-alet.speech.js";
import { publicAletSubmissions } from "./public-alet.submissions.js";

const PAGE_SIZE = 8;
/** Ranked whole and then cut into pages, so that no guide moves between two pages and is missed. */
const MOST_RANKED = PAGE_SIZE * 20 + 1;
const PHISHING_GUIDE = "stay-safe-from-phishing";

/**
 * What a visitor may read: published, approved, not expired, and about
 * something this deployment has turned on. Checked in the query of every read, never from a
 * cache, so withdrawing something takes effect on the next request.
 */
const publicNow = () => ({
  ...reviewedHere(),
  status: "PUBLISHED" as const,
  locale: DEFAULT_LOCALE,
  AND: [
    { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    { OR: [{ requires: null }, { requires: { in: capabilitiesOn() } }] },
  ],
});

const publicFields = {
  version: true,
  locale: true,
  title: true,
  summary: true,
  body: true,
  publishedAt: true,
  approvedAt: true,
  content: { select: { key: true, topic: true } },
} satisfies Prisma.PublicAletContentVersionSelect;

type PublicRow = Prisma.PublicAletContentVersionGetPayload<{ select: typeof publicFields }>;

export interface FoundGuide {
  key: string;
  topic: string;
  title: string;
  summary: string;
  version: number;
}
export interface SourceRow extends FoundGuide {
  versionId: string;
  kind: "GUIDE" | "CLAIM";
  body: unknown;
  /** The feature it describes is off in this service. */
  setupOff: boolean;
  publishedAt: Date | null;
  approvedAt: Date | null;
}

export interface ResolvedLink {
  key: LinkKey;
  label: string;
  url: string;
}

async function disabledSwitches(): Promise<Set<string>> {
  const rows = await prisma.publicAletSwitch.findMany({ where: { disabled: true }, select: { key: true } });
  return new Set(rows.map((r) => r.key));
}

function resolveLink(key: LinkKey, off: Set<string>): ResolvedLink | null {
  if (off.has(`link:${key}`)) return null;
  const destination = linkDestination(key);
  if (!destination) return null;
  // A deployment pointed at an http address must not hand visitors to it.
  if (env.NODE_ENV === "production" && !/^(https:|mailto:)/.test(destination.url)) return null;
  return { key, ...destination };
}

function present(row: PublicRow, off: Set<string>) {
  const body: ContentBody = contentBodySchema.parse(row.body);
  return {
    key: row.content.key,
    topic: row.content.topic,
    version: row.version,
    locale: row.locale,
    title: row.title,
    summary: row.summary,
    paragraphs: body.paragraphs,
    background: body.background,
    steps: body.steps,
    warning: body.warning,
    appliesTo: body.appliesTo,
    standing: body.standing,
    links: body.linkKeys.map((k) => resolveLink(k, off)).filter((l): l is ResolvedLink => l !== null),
    publishedAt: row.publishedAt,
    /** Null when nobody reviewed it, which only a local demo can produce. */
    reviewedAt: row.approvedAt,
  };
}

/**
 * Words that mean the same thing to a visitor. Small and written by hand: it
 * decides which guide is found, never what the guide says.
 */
const SYNONYMS: string[][] = [
  ["outlook", "microsoft", "office", "365", "exchange", "hotmail"],
  ["gmail", "google"],
  ["connect", "link", "integrate", "sync"],
  ["domain", "dns"],
  ["spf", "dkim", "dmarc", "authentication"],
  ["invite", "invitation", "invited"],
  ["signup", "register", "registration"],
  ["login", "signin", "sign"],
  ["mfa", "2fa", "authenticator", "verification"],
  ["delete", "erase", "removal"],
  ["navigate", "navigation"],
];

/** Nobody's address or number helps to find a guide or to answer from one. */
export const replaceContacts = (text: string, address: string, number: string) =>
  text.replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>,;]+/g, address).replace(/\+?\d[\d\s().-]{7,}\d/g, number);

/** Say nothing about the subject, and would match unrelated guides. */
const EMPTY_WORDS = new Set(["much", "many", "app", "please", "hi", "hello", "hey", "thanks"]);

/** One tsquery per word typed, each matching the word or its synonyms. */
export function searchGroups(query: string): string[] {
  // "up" and "in" are stop words, so left alone "sign up" would search for
  // "sign" and find the sign-in guides.
  const words =
    replaceContacts(query, " ", " ")
      .toLowerCase()
      .replace(/\b(?:sign|signing)[\s-]?up\b/g, "signup")
      .replace(/\b(?:sign|log|signing|logging)[\s-]?(?:in|on)\b/g, "signin")
      .replace(/\b(?:get|getting|find|finding) (?:my way )?around\b/g, "navigate")
      .replace(/\bwho are you\b|\bare you (?:an? )?(?:real |chat ?)?(?:robot|bot|human|person|ai|machine)\b/g, "alet assistant")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words)].filter((word) => !EMPTY_WORDS.has(word) || new Set(words).size === 1).slice(0, 12).map((word) => {
    const family = SYNONYMS.find((group) => group.includes(word)) ?? [word];
    return [...new Set([word, ...family])].map((w) => (w.length > 2 ? `${w}:*` : w)).join(" | ");
  });
}

/** Published items of one of the kinds that are records rather than articles. */
const recordsOf = (kind: PublicAletContentKind) =>
  prisma.publicAletContentVersion.findMany({
    where: { ...publicNow(), content: { kind } },
    orderBy: [{ content: { displayRank: "asc" } }, { title: "asc" }],
    select: { ...publicFields, expiresAt: true, content: { select: { id: true, key: true, topic: true } } },
  });

type RecordRow = Awaited<ReturnType<typeof recordsOf>>[number];
const FINISHED = ["RESOLVED", "COMPLETED", "CANCELLED", "ENDED"];

/** Parts of the service that a started, unfinished incident names. */
function affectedParts(notices: RecordRow[]): Set<string> {
  return new Set(
    notices.flatMap((n) => {
      const { state, components, startsAt } = noticeBodySchema.parse(n.body);
      return n.content.topic === "incident" && !FINISHED.includes(state) && new Date(startsAt) <= new Date() ? components : [];
    })
  );
}

/** A guide may be read while the feature it describes is off here. */
function setupOff(key: string): boolean {
  const route = ONBOARDING_ROUTES.find((r) => r.guideKey === key);
  return route !== undefined && !CAPABILITIES[route.capability]!();
}

/** Guides among these that describe something no published record confirms for any provider. */
async function notConfirmed(keys: string[]): Promise<Set<string>> {
  const asked = keys.filter((key) => RESTS_ON_RECORD[key]);
  if (asked.length === 0) return new Set();
  const rows = await recordsOf("CAPABILITY");
  return new Set(asked.filter((key) => !providerSupport(RESTS_ON_RECORD[key]!, rows).some((p) => p.state === "AVAILABLE" || p.state === "LIMITED")));
}

/** What is approved for each provider. No record means not verified. */
function providerSupport(goal: string, rows: RecordRow[]) {
  return PROVIDERS.map((p) => {
    const row = rows.find((r) => r.content.key === `${goal}-${p.id}`);
    const record = row && capabilityBodySchema.parse(row.body);
    // Approved in general, but not something this deployment can do.
    const off = record && record.state !== "NOT_SUPPORTED" && !goalReady(goal, p.id);
    return !row || !record || off
      ? { provider: p.id, label: p.label, state: "NOT_VERIFIED" as const, caveats: [], reviewedAt: null, key: null, version: null }
      : { provider: p.id, label: p.label, state: record.state, caveats: record.caveats, reviewedAt: row.approvedAt, key: row.content.key, version: row.version };
  });
}

/** Which of these guides can be read now. */
async function publishedKeys(keys: string[]): Promise<Set<string>> {
  const rows = await prisma.publicAletContent.findMany({
    where: { kind: "GUIDE", key: { in: keys }, versions: { some: publicNow() } },
    select: { key: true },
  });
  return new Set(rows.map((r) => r.key));
}

/** Spelled correctly, though the guides may not use them: "where" must not become "there". */
const EVERYDAY = new Set("what when where which while whose will would could should does done have having with from this that these those they them then than there here your yours mine about some someone somebody anyone many much more most very just like want need make made take give gives given tell know good best still ever never please thanks hello".split(" "));

/**
 * The query with likely typing mistakes put right, using only words that
 * published guides contain. Null when there is nothing to correct.
 */
async function respell(query: string): Promise<string | null> {
  const rows = await prisma.publicAletContentVersion.findMany({ where: { ...publicNow(), content: { kind: "GUIDE" } }, select: { searchText: true } });
  const known = new Set(rows.flatMap((r) => r.searchText.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []));
  let changed = false;
  const fixed = query.replace(/[\p{L}]{4,}/gu, (word) => {
    const typed = word.toLowerCase();
    if (known.has(typed) || EVERYDAY.has(typed)) return word;
    let best = typed.length > 7 ? 3 : 2; // at most two mistakes in a long word, one in a short one
    let found: string | null = null;
    for (const k of known) {
      if (k[0] !== typed[0]) continue; // people rarely miss the first letter
      const d = distance(typed, k);
      if (d < best) [best, found] = [d, k];
    }
    if (!found) return word;
    changed = true;
    return found;
  });
  return changed ? fixed : null;
}

/** `publicNow` for the two searches below, with the kind and topic wanted. */
const searchable = (kinds: PublicAletContentKind[], topic: string | undefined) => Prisma.sql`
  c.kind::text = ANY(${kinds}::text[])
  AND v.status = 'PUBLISHED'
  AND v.locale = ${DEFAULT_LOCALE}
  ${env.NODE_ENV === "production" ? Prisma.sql`AND v.approved_by_user_id IS NOT NULL` : Prisma.empty}
  AND (v.expires_at IS NULL OR v.expires_at > now() AT TIME ZONE 'UTC')
  AND (v.requires IS NULL OR v.requires = ANY(${capabilitiesOn()}::text[]))
  ${topic ? Prisma.sql`AND c.topic = ${topic}` : Prisma.empty}`;

type Found = FoundGuide & { id: string };

async function match(groups: string[], kinds: PublicAletContentKind[], topic: string | undefined, limit: number): Promise<Found[]> {
  if (groups.length === 0) return [];
  // Every word is its own query; `numnode` drops the ones that are only
  // stop words ("how", "the"). At least half of what is left must match, so
  // one incidental word does not present an unrelated guide as an answer.
  return prisma.$queryRaw<Found[]>(Prisma.sql`
      WITH q AS (
        SELECT to_tsquery('english', g) AS tsq
        FROM unnest(ARRAY[${Prisma.join(groups)}]::text[]) AS g
        WHERE numnode(to_tsquery('english', g)) > 0
      ),
      scored AS (
        SELECT v.id, c.key, c.topic, v.title, v.summary, v.version, c.display_rank,
               count(*) FILTER (WHERE to_tsvector('english', v.search_text) @@ q.tsq) AS matched,
               count(*) AS asked,
               sum(ts_rank(
                 setweight(to_tsvector('english', v.title), 'A') ||
                 setweight(to_tsvector('english', v.search_text), 'C'), q.tsq)) AS rank
        FROM public_alet_content_versions v
        JOIN public_alet_content c ON c.id = v.content_id
        CROSS JOIN q
        WHERE ${searchable(kinds, topic)}
        GROUP BY v.id, c.key, c.topic, v.title, v.summary, v.version, c.display_rank
      )
      SELECT id, key, topic, title, summary, version
      FROM scored
      WHERE matched > 0 AND matched * 2 >= asked
      ORDER BY matched DESC, rank DESC, display_rank, key
      LIMIT ${limit}
    `);
}

/**
 * How close in meaning a passage must be to count. Measured with this model:
 * unrelated questions reach about 0.6, and the right guide usually 0.63 to 0.8.
 */
const CLOSE = 0.62;
const MOST_BY_MEANING = 5;

/** Items whose passages mean something close to the question, closest first. */
async function similar(query: string, kinds: PublicAletContentKind[], topic: string | undefined): Promise<Found[]> {
  try {
    const model = await embedder();
    const text = replaceContacts(query, " ", " ").trim();
    if (!model || !text) return [];
    const vector = await model.query(text);
    return await prisma.$queryRaw<Found[]>(Prisma.sql`
      SELECT v.id, c.key, c.topic, v.title, v.summary, v.version
      FROM public_alet_search_passages p
      JOIN public_alet_content_versions v ON v.id = p.version_id
      JOIN public_alet_content c ON c.id = v.content_id
      CROSS JOIN LATERAL (SELECT sum(a * b) AS closeness FROM unnest(p.embedding, ${vector}::real[]) AS pair(a, b)) near
      WHERE p.embedding_model = ${model.id} AND ${searchable(kinds, topic)}
      GROUP BY v.id, c.key, c.topic, v.title, v.summary, v.version
      HAVING max(closeness) >= ${CLOSE}
      ORDER BY max(closeness) DESC, c.key
      LIMIT ${MOST_BY_MEANING}
    `);
  } catch (error) {
    // Search by words still works, so nobody is turned away for this.
    logger.error({ err: error }, "Public chatbot: search by meaning failed");
    return [];
  }
}

/** Items whose example questions are most like this one, most alike first. */
async function byExample(query: string, kinds: PublicAletContentKind[], topic: string | undefined): Promise<Found[]> {
  const keys = (await likeExamples(replaceContacts(spelled(query), " ", " "))).map((e) => e.leadsTo).filter((key) => !key.startsWith("@")).slice(0, MOST_BY_MEANING);
  if (keys.length === 0) return [];
  const rows = await prisma.publicAletContentVersion.findMany({
    where: { ...publicNow(), content: { key: { in: keys }, kind: { in: kinds }, ...(topic ? { topic } : {}) } },
    select: { id: true, title: true, summary: true, version: true, content: { select: { key: true, topic: true } } },
  });
  return rows.map(({ content, ...row }) => ({ ...row, ...content })).sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
}

/** These have facts of their own to protect, so a close match goes straight there. The rest are only a second choice. */
const PROTECTED: AnswerRoute[] = ["security", "privacy", "contact", "sales", "plans", "status", "trust"];
const VERY_ALIKE = 0.82;
const NEARLY_THE_SAME = 0.9;

/**
 * One list from several: an item earns more the higher each search placed it, so
 * what both agree on comes first (reciprocal rank fusion).
 */
function fuse(...lists: Found[][]): Found[] {
  const scores = new Map<string, { item: Found; score: number }>();
  for (const list of lists) {
    list.forEach((item, i) => {
      const score = (scores.get(item.id)?.score ?? 0) + 1 / (60 + i);
      scores.set(item.id, { item, score });
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map(({ item }) => item);
}

export const publicAletService = {
  /** On only when the setting is on and staff have not stopped it. */
  async isOpen(): Promise<boolean> {
    if (!env.PUBLIC_ALET_ENABLED) return false;
    return !(await disabledSwitches()).has("chat");
  },

  async assertAnswers(): Promise<void> {
    if (aiConfigured() && !(await disabledSwitches()).has("ai")) return;
    throw new AppError("AI answers are not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE, { reason: "AI_UNAVAILABLE" });
  },

  async assertOpen(): Promise<void> {
    if (await publicAletService.isOpen()) return;
    throw new AppError("The assistant is not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE, { reason: "NOT_ACCEPTED" });
  },

  /** Plans, status and the other screens can each be stopped by themselves. */
  async assertScreen(screen: (typeof SCREENS)[number]): Promise<void> {
    if (!(await disabledSwitches()).has(screen)) return;
    throw new AppError("This information is not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE);
  },

  async config() {
    const off = await disabledSwitches();
    const enabled = env.PUBLIC_ALET_ENABLED && !off.has("chat");
    const link = (key: LinkKey) => resolveLink(key, off);
    return {
      enabled,
      name: env.PUBLIC_ALET_NAME,
      writingHelp: writingHelpOn(),
      voice: voiceOn(),
      /** Whether this server has a voice of its own to read answers with. */
      clearVoice: voiceOn() && hasClearVoice(),
      aiAnswers: enabled && aiConfigured() && !off.has("ai"),
      ...publicAletSubmissions.offered(off),
      sessions: guestSessions.enabled(),
      noticeVersion: env.PUBLIC_ALET_NOTICE_VERSION ?? null,
      noticeDate: env.PUBLIC_ALET_NOTICE_DATE ?? null,
      /** Whether the chat may say which of its parts are used. */
      counts: countsOn(),
      topics: GUIDE_TOPICS.map(({ id, label }) => ({ id, label })),
      screens: SCREENS.filter((s) => !off.has(s)),
      defaultLocale: DEFAULT_LOCALE,
      locales: PUBLIC_LOCALES,
      links: {
        signIn: link("sign_in"),
        support: link("contact_support"),
        sales: link("contact_sales"),
        pricing: link("pricing"),
        help: link("help_center"),
        privacy: link("privacy_notice"),
        privacyContact: link("contact_privacy"),
        terms: link("terms"),
        statusPage: link("status_page"),
        product: link("product_page"),
        contactPage: link("contact_page"),
        abuse: link("report_abuse"),
        accessibility: link("accessibility"),
      },
    };
  },

  async topics() {
    const rows = await prisma.publicAletContent.findMany({
      where: { kind: "GUIDE", versions: { some: publicNow() } },
      select: { topic: true },
    });
    const counts = new Map<string, number>();
    for (const { topic } of rows) counts.set(topic, (counts.get(topic) ?? 0) + 1);
    return {
      topics: GUIDE_TOPICS.filter((t) => counts.has(t.id)).map((t) => ({ ...t, guideCount: counts.get(t.id)! })),
    };
  },

  async topicGuides(topic: string) {
    const rows = await prisma.publicAletContentVersion.findMany({
      where: { ...publicNow(), content: { kind: "GUIDE", topic } },
      orderBy: [{ content: { displayRank: "asc" } }, { title: "asc" }],
      take: 50,
      select: { title: true, summary: true, version: true, content: { select: { key: true, topic: true } } },
    });
    return { guides: rows.map(({ content, ...r }) => ({ ...content, ...r })) };
  },

  /** These guides, in this order, where they are published. */
  async guidesNamed(keys: string[]): Promise<FoundGuide[]> {
    const rows = await prisma.publicAletContentVersion.findMany({
      where: { ...publicNow(), content: { kind: "GUIDE", key: { in: keys } } },
      select: { title: true, summary: true, version: true, content: { select: { key: true, topic: true } } },
    });
    return keys.flatMap((key) => rows.filter((r) => r.content.key === key).map(({ content, ...r }) => ({ ...content, ...r })));
  },

  async search(input: { query: string; topic?: string; page: number }) {
    const find = (query: string) => match(searchGroups(query), ["GUIDE"], input.topic, MOST_RANKED);
    let found = await find(input.query);
    let corrected: string | null = null;
    const route = routeFor(input.query);
    // Not for a question with its own screen: a near word would mislead there.
    if (found.length === 0 && !route) {
      const other = await respell(input.query);
      if (other) found = await find(other);
      if (found.length) corrected = other;
    }
    if (!route) found = fuse(found, ...(await Promise.all([similar(corrected ?? input.query, ["GUIDE"], input.topic), byExample(input.query, ["GUIDE"], input.topic)])));
    found = found.slice((input.page - 1) * PAGE_SIZE, input.page * PAGE_SIZE + 1);
    const rows = found.map(({ key, topic, title, summary, version }) => ({ key, topic, title, summary, version }));
    const results = rows.slice(0, PAGE_SIZE);
    // Shows where guides are missing. Never the words that were searched for.
    if (input.page === 1) logger.info({ results: results.length, more: rows.length > PAGE_SIZE, topic: input.topic ?? null, route, corrected: corrected !== null }, "Public chatbot: search handled");
    return { results, hasMore: rows.length > PAGE_SIZE, corrected, route, incident: await publicAletService.incidentFor(results.map((r) => r.key)) };
  },

  /** Whether a published incident may be the reason for a problem these guides are about. */
  async incidentFor(keys: string[]): Promise<boolean> {
    const parts = PROBLEM_ROUTES.flatMap((r) => (r.component !== null && keys.includes(r.guideKey) ? [r.component as string] : []));
    if (parts.length === 0 || (await disabledSwitches()).has("status")) return false;
    const affected = affectedParts(await recordsOf("NOTICE"));
    return parts.some((p) => affected.has(p));
  },

  /** What an AI answer may be written from: the best few published items. */
  /** The fixed screen whose example questions are most like this one, unless a guide's are more so. */
  async screenLike(question: string): Promise<{ route: AnswerRoute; sure: boolean } | null> {
    const [first] = await likeExamples(replaceContacts(spelled(question), " ", " "));
    if (!first?.leadsTo.startsWith("@") || first.leadsTo === "@none") return null;
    const route = first.leadsTo.slice(1) as AnswerRoute;
    return { route, sure: first.closeness >= (PROTECTED.includes(route) ? VERY_ALIKE : NEARLY_THE_SAME) && !guideAnswers(route, question) };
  },

  /** The guide known to answer a question that is almost the same as this one. */
  async guideLike(question: string): Promise<string | null> {
    const [first] = await likeExamples(replaceContacts(spelled(question), " ", " "));
    return first && !first.leadsTo.startsWith("@") && first.closeness >= NEARLY_THE_SAME ? first.leadsTo : null;
  },

  async sourcesFor(question: string): Promise<SourceRow[]> {
    const kinds: PublicAletContentKind[] = ["GUIDE", "CLAIM"];
    // As typed, and with typing mistakes put right: a name the guides do not
    // know may be spelled correctly, so what was typed counts as well.
    // Left alone when it is not about Zoiko Mail: "invented" is not "invited".
    const right = spelled(question);
    const elsewhere = (await likeExamples(replaceContacts(right, " ", " ")))[0]?.leadsTo === "@none";
    const other = elsewhere ? null : ((await respell(right)) ?? (right === question ? null : right));
    const lists = await Promise.all([question, ...(other ? [other] : [])].flatMap((q) => [match(searchGroups(q), kinds, undefined, 10), similar(q, kinds, undefined)]));
    // The best match of each search always counts: one that only a single
    // search knows would otherwise lose to four that both half agree on.
    const alike = await byExample(question, kinds, undefined);
    const ranked = fuse(alike, ...lists);
    const best = new Set([...alike.slice(0, 2), ...lists.flatMap((list) => list.slice(0, 1))].map((f) => f.id));
    // The guide with the most similar known question is never the one left out.
    const wanted = new Set([...alike.slice(0, 1).map((f) => f.id), ...ranked.filter((f) => best.has(f.id)).map((f) => f.id), ...ranked.map((f) => f.id)]);
    const kept = new Set([...wanted].slice(0, 4));
    const found = ranked.filter((f) => kept.has(f.id));
    const rows = await prisma.publicAletContentVersion.findMany({
      where: { ...publicNow(), id: { in: found.map((f) => f.id) } },
      select: { id: true, body: true, publishedAt: true, approvedAt: true, content: { select: { kind: true } } },
    });
    return found.flatMap(({ id, ...f }) => {
      const row = rows.find((r) => r.id === id);
      if (!row) return [];
      const { publishedAt, approvedAt } = row;
      const body = contentBodySchema.parse(row.body);
      // "Ask the team" and "does not apply" are not facts to answer from.
      if (body.standing !== "CONFIRMED") return [];
      return [{ ...f, versionId: id, kind: row.content.kind as SourceRow["kind"], body, setupOff: setupOff(f.key), publishedAt, approvedAt }];
    });
  },

  /** One guide, exactly the version the visitor has open, or a clear refusal. */
  async sourceNamed({ key, version }: { key: string; version: number }): Promise<SourceRow[]> {
    const row = await prisma.publicAletContentVersion.findFirst({
      where: { ...publicNow(), version, content: { key, kind: "GUIDE" } },
      select: { ...publicFields, id: true },
    });
    if (!row) throw new AppError("This guide has changed since it was opened.", 410, ErrorCodes.SOURCE_WITHDRAWN);
    const { id, content, title, summary, publishedAt, approvedAt } = row;
    return [{ ...content, title, summary, version, versionId: id, kind: "GUIDE", body: contentBodySchema.parse(row.body), setupOff: setupOff(key), publishedAt, approvedAt }];
  },

  notConfirmed,

  /** Which of these key@version pairs may still be shown. */
  async current(refs: string[]): Promise<{ current: string[] }> {
    const rows = await prisma.publicAletContentVersion.findMany({
      where: { ...publicNow(), content: { key: { in: refs.map((r) => r.split("@")[0]!) } } },
      select: { version: true, content: { select: { key: true } } },
    });
    const live = new Set(rows.map((r) => `${r.content.key}@${r.version}`));
    return { current: refs.filter((r) => live.has(r)) };
  },

  /** Changes whenever something is published, withdrawn or switched off. */
  async published(): Promise<string> {
    const [all, off] = await Promise.all([
      prisma.publicAletContentVersion.aggregate({ where: publicNow(), _count: true, _sum: { version: true }, _max: { publishedAt: true, updatedAt: true } }),
      disabledSwitches(),
    ]);
    return JSON.stringify([all, [...off].sort()]);
  },

  stillPublished: (versionIds: string[]) =>
    prisma.publicAletContentVersion.count({ where: { ...publicNow(), id: { in: versionIds } } }),

  async currentGuides(guides: FoundGuide[]): Promise<FoundGuide[]> {
    const live = await publishedKeys(guides.map((g) => g.key));
    return guides.filter((g) => live.has(g.key));
  },

  async problems() {
    const [live, notices, rows, off] = await Promise.all([
      publishedKeys([...PROBLEM_ROUTES.map((r) => r.guideKey), PHISHING_GUIDE]),
      recordsOf("NOTICE"),
      recordsOf("CAPABILITY"),
      disabledSwitches(),
    ]);
    const affected = affectedParts(notices);
    return {
      phishingGuideKey: live.has(PHISHING_GUIDE) ? PHISHING_GUIDE : null,
      /** Published support for connecting each provider, for the mailbox problem. */
      providers: providerSupport("connect", rows),
      routes: PROBLEM_ROUTES.map(({ component, ...r }) => ({
        ...r,
        guideKey: live.has(r.guideKey) ? r.guideKey : null,
        /** A published incident may be the reason, so it is mentioned first. */
        incident: component !== null && affected.has(component) && !off.has("status"),
      })),
    };
  },

  /** Every approved plan now in effect. The visitor picks a market first. */
  async plans() {
    const rows = await recordsOf("PLAN");
    // A price on screen is asked for again when one ends or another begins.
    const now = Date.now();
    const turns = rows.flatMap((row) => [row.expiresAt, new Date(planBodySchema.parse(row.body).effectiveAt)]).filter((d): d is Date => d !== null && d.getTime() > now);
    const validUntil = turns.length ? new Date(Math.min(...turns.map((d) => d.getTime()))) : null;
    const plans = rows
      .map((row) => ({ ...planBodySchema.parse(row.body), key: row.content.key, title: row.title, summary: row.summary, version: row.version, publishedAt: row.publishedAt, reviewedAt: row.approvedAt }))
      .filter((p) => new Date(p.effectiveAt) <= new Date());
    // Changes whenever any plan does, so the page can say prices were updated.
    const revision = createHash("sha256").update(JSON.stringify(plans.map((p) => [p.key, p.version]))).digest("hex").slice(0, 12);
    return { revision, validUntil, plans };
  },

  /**
   * What the status team has published. Three facts are kept apart: a part
   * that was confirmed working, one nobody has confirmed, and whether a notice
   * exists. The absence of a notice is never turned into "working".
   */
  async status() {
    const [[health], notices] = await Promise.all([recordsOf("HEALTH"), recordsOf("NOTICE")]);
    // An expired record is not evidence of anything now, but saying when the
    // service was last confirmed is more honest than saying it never was.
    const last = health
      ? null
      : await prisma.publicAletContentVersion.findFirst({
          where: { ...reviewedHere(), locale: DEFAULT_LOCALE, status: "PUBLISHED", expiresAt: { lte: new Date() }, content: { kind: "HEALTH" } },
          select: { publishedAt: true, body: true },
        });
    const affected = affectedParts(notices);
    const named = health ?? last;
    // Parts this service does not offer are left out, not called unconfirmed.
    const notOffered = new Set(named ? healthBodySchema.parse(named.body).components.filter((c) => c.state === "NOT_OFFERED").map((c) => c.id) : []);
    const known = new Map(health ? healthBodySchema.parse(health.body).components.map((c) => [c.id, c.state]) : []);
    const history = await prisma.publicAletContentVersion.findMany({
      where: { ...reviewedHere(), contentId: { in: notices.map((n) => n.content.id) }, locale: DEFAULT_LOCALE, status: { in: ["PUBLISHED", "SUPERSEDED"] } },
      orderBy: { version: "desc" },
      select: { contentId: true, body: true, publishedAt: true, version: true },
    });
    return {
      /** Made to try the chat out, and never to be taken for real news. */
      sample: env.NODE_ENV !== "production",
      verified: Boolean(health),
      confirmedAt: named?.publishedAt ?? null,
      stale: last !== null,
      validUntil: health?.expiresAt ?? null,
      components: COMPONENTS.filter((c) => !notOffered.has(c.id)).map((c) => {
        const state = known.get(c.id) ?? ("UNKNOWN" as const);
        // Never "working" for a part that an open incident says is affected.
        return { ...c, state: state === "OPERATIONAL" && affected.has(c.id) ? ("UNKNOWN" as const) : state };
      }),
      notices: notices
        .map((n) => {
          const { state, components, startsAt, endsAt, estimatedAt, nextUpdateAt, region } = noticeBodySchema.parse(n.body);
          return {
            key: n.content.key,
            type: n.content.topic,
            title: n.title,
            /** What visitors may notice, in the words that were reviewed. */
            summary: n.summary,
            state,
            version: n.version,
            finished: FINISHED.includes(state),
            /** The published window has passed and nobody has said how it went. */
            overdue: n.content.topic === "maintenance" && !FINISHED.includes(state) && endsAt !== null && new Date(endsAt) <= new Date(),
            region,
            components: COMPONENTS.filter((c) => components.includes(c.id)).map((c) => c.label),
            startsAt,
            endsAt,
            estimatedAt,
            nextUpdateAt,
            validUntil: n.expiresAt,
            updates: history
              .filter((h) => h.contentId === n.content.id)
              .map((h) => {
                const body = noticeBodySchema.parse(h.body);
                return { version: h.version, state: body.state, text: body.update, publishedAt: h.publishedAt };
              }),
          };
        })
        .sort((a, b) => Number(a.finished) - Number(b.finished) || b.startsAt.localeCompare(a.startsAt)),
    };
  },

  /** Connect, migrate and host for each provider. No record means not verified. */
  async moving() {
    const [rows, live] = await Promise.all([recordsOf("CAPABILITY"), publishedKeys(MOVE_GOALS.map((g) => g.guideKey))]);
    return {
      providers: PROVIDERS,
      goals: MOVE_GOALS.map((goal) => ({
        ...goal,
        guideKey: live.has(goal.guideKey) ? goal.guideKey : null,
        support: providerSupport(goal.id, rows),
      })),
    };
  },

  async guide(key: string) {
    return publicAletService.read("GUIDE", key);
  },

  async read(kind: PublicAletContentKind, key: string) {
    const row = await prisma.publicAletContentVersion.findFirst({
      where: { ...publicNow(), content: { key, kind } },
      select: publicFields,
    });
    if (row) {
      return { ...present(row, await disabledSwitches()), setupOff: setupOff(key), notConfirmed: (await notConfirmed([key])).has(key), incident: await publicAletService.incidentFor([key]) };
    }

    // "Withdrawn" is said only about something the public could already read;
    // an unpublished key looks the same as one that never existed.
    const wasPublic = await prisma.publicAletContentVersion.count({
      where: { ...reviewedHere(), content: { key, kind }, locale: DEFAULT_LOCALE, publishedAt: { not: null } },
    });
    if (wasPublic) {
      const named = await prisma.publicAletContentVersion.findFirst({
        where: { ...reviewedHere(), content: { key, kind }, locale: DEFAULT_LOCALE, replacementKey: { not: null } },
        orderBy: { version: "desc" },
        select: { replacementKey: true },
      });
      const replacement = named
        ? await prisma.publicAletContentVersion.findFirst({
            where: { ...publicNow(), content: { key: named.replacementKey!, kind } },
            select: { title: true, content: { select: { key: true } } },
          })
        : null;
      throw new AppError(
        "This guide is no longer available.",
        410,
        ErrorCodes.SOURCE_WITHDRAWN,
        replacement ? { replacement: { key: replacement.content.key, title: replacement.title } } : undefined
      );
    }
    throw new AppError("No published guide was found.", 404, ErrorCodes.SOURCE_UNVERIFIED);
  },

  /** Every trust topic, including the ones nothing is approved for. */
  async claims() {
    const [before, rows, off] = await Promise.all([
      prisma.publicAletContent.findMany({
        where: { kind: "CLAIM", versions: { some: { ...reviewedHere(), locale: DEFAULT_LOCALE, publishedAt: { not: null } } } },
        select: { topic: true },
      }),
      prisma.publicAletContentVersion.findMany({
        where: { ...publicNow(), content: { kind: "CLAIM" } },
        orderBy: [{ content: { displayRank: "asc" } }, { title: "asc" }],
        select: publicFields,
      }),
      disabledSwitches(),
    ]);
    const claims = rows.map((r) => present(r, off));
    const said = new Set(before.map((b) => b.topic));
    return {
      topics: CLAIM_TOPICS.map((t) => {
        const own = claims.filter((c) => c.topic === t.id);
        return { ...t, status: own.length ? ("PUBLISHED" as const) : said.has(t.id) ? ("WITHDRAWN" as const) : ("UNVERIFIED" as const), claims: own };
      }),
    };
  },

  async onboarding() {
    const [guides, off, rows] = await Promise.all([
      publishedKeys(ONBOARDING_ROUTES.map((r) => r.guideKey)),
      disabledSwitches(),
      recordsOf("CAPABILITY"),
    ]);
    const connects = providerSupport("connect", rows).some((p) => p.state === "AVAILABLE" || p.state === "LIMITED");
    return {
      routes: ONBOARDING_ROUTES.map((r) => {
        const link = resolveLink(r.linkKey, off);
        // Reading about a feature and being able to start it are separate:
        // the guide can be published while the feature is off here.
        const available = CAPABILITIES[r.capability]!() && link !== null && (r.id !== "connect_email" || connects);
        return {
          id: r.id,
          title: r.title,
          description: r.description,
          guideKey: guides.has(r.guideKey) ? r.guideKey : null,
          action: available ? link : null,
        };
      }),
    };
  },

  async link(key: LinkKey) {
    const link = resolveLink(key, await disabledSwitches());
    if (!link) throw new AppError("That link is not available.", 404, ErrorCodes.NOT_FOUND);
    return link;
  },
};

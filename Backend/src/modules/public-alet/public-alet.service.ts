import { Prisma, type PublicAletContentKind } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import {
  CAPABILITIES,
  CLAIM_TOPICS,
  DEFAULT_LOCALE,
  GUIDE_TOPICS,
  ONBOARDING_ROUTES,
  PUBLIC_LOCALES,
  linkDestination,
  type LinkKey,
} from "./public-alet.catalog.js";
import { contentBodySchema, type ContentBody } from "./public-alet.schema.js";

const PAGE_SIZE = 8;

/**
 * What a visitor may read: published and not expired. Checked in the query of
 * every read, never from a cache, so withdrawing something takes effect on
 * the next request.
 */
const publicNow = () => ({
  status: "PUBLISHED" as const,
  locale: DEFAULT_LOCALE,
  OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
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
];

/** One tsquery per word typed, each matching the word or its synonyms. */
export function searchGroups(query: string): string[] {
  // "up" and "in" are stop words, so left alone "sign up" would search for
  // "sign" and find the sign-in guides.
  const words =
    query
      .toLowerCase()
      .replace(/\b(?:sign|signing)[\s-]?up\b/g, "signup")
      .replace(/\b(?:sign|log|signing|logging)[\s-]?(?:in|on)\b/g, "signin")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words)].slice(0, 12).map((word) => {
    const family = SYNONYMS.find((group) => group.includes(word)) ?? [word];
    return [...new Set([word, ...family])].map((w) => (w.length > 2 ? `${w}:*` : w)).join(" | ");
  });
}

export const publicAletService = {
  /** On only when the setting is on and staff have not stopped it. */
  async isOpen(): Promise<boolean> {
    if (!env.PUBLIC_ALET_ENABLED) return false;
    return !(await disabledSwitches()).has("chat");
  },

  async assertOpen(): Promise<void> {
    if (await publicAletService.isOpen()) return;
    throw new AppError("The assistant is not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE);
  },

  async config() {
    const off = await disabledSwitches();
    const enabled = env.PUBLIC_ALET_ENABLED && !off.has("chat");
    const link = (key: LinkKey) => resolveLink(key, off);
    return {
      enabled,
      name: env.PUBLIC_ALET_NAME,
      aiAnswers: false,
      defaultLocale: DEFAULT_LOCALE,
      locales: PUBLIC_LOCALES,
      links: {
        support: link("contact_support"),
        sales: link("contact_sales"),
        pricing: link("pricing"),
        help: link("help_center"),
        privacy: link("privacy_notice"),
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

  async search(input: { query: string; topic?: string; page: number }) {
    const groups = searchGroups(input.query);
    if (groups.length === 0) return { results: [], hasMore: false };
    // Every word is its own query; `numnode` drops the ones that are only
    // stop words ("how", "the"). At least half of what is left must match, so
    // one incidental word does not present an unrelated guide as an answer.
    const rows = await prisma.$queryRaw<
      Array<{ key: string; topic: string; title: string; summary: string; version: number }>
    >(Prisma.sql`
      WITH q AS (
        SELECT to_tsquery('english', g) AS tsq
        FROM unnest(ARRAY[${Prisma.join(groups)}]::text[]) AS g
        WHERE numnode(to_tsquery('english', g)) > 0
      ),
      scored AS (
        SELECT c.key, c.topic, v.title, v.summary, v.version, c.display_rank,
               count(*) FILTER (WHERE to_tsvector('english', v.search_text) @@ q.tsq) AS matched,
               count(*) AS asked,
               sum(ts_rank(
                 setweight(to_tsvector('english', v.title), 'A') ||
                 setweight(to_tsvector('english', v.search_text), 'C'), q.tsq)) AS rank
        FROM public_alet_content_versions v
        JOIN public_alet_content c ON c.id = v.content_id
        CROSS JOIN q
        WHERE c.kind = 'GUIDE'
          AND v.status = 'PUBLISHED'
          AND v.locale = ${DEFAULT_LOCALE}
          AND (v.expires_at IS NULL OR v.expires_at > now() AT TIME ZONE 'UTC')
          ${input.topic ? Prisma.sql`AND c.topic = ${input.topic}` : Prisma.empty}
        GROUP BY c.key, c.topic, v.title, v.summary, v.version, c.display_rank
      )
      SELECT key, topic, title, summary, version
      FROM scored
      WHERE matched > 0 AND matched * 2 >= asked
      ORDER BY matched DESC, rank DESC, display_rank, key
      LIMIT ${PAGE_SIZE + 1} OFFSET ${(input.page - 1) * PAGE_SIZE}
    `);
    return { results: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
  },

  async guide(key: string) {
    return publicAletService.read("GUIDE", key);
  },

  async read(kind: PublicAletContentKind, key: string) {
    const row = await prisma.publicAletContentVersion.findFirst({
      where: { ...publicNow(), content: { key, kind } },
      select: publicFields,
    });
    if (row) return present(row, await disabledSwitches());

    // "Withdrawn" is said only about something the public could already read;
    // an unpublished key looks the same as one that never existed.
    const wasPublic = await prisma.publicAletContentVersion.count({
      where: { content: { key, kind }, locale: DEFAULT_LOCALE, publishedAt: { not: null } },
    });
    if (wasPublic) {
      throw new AppError("This guide is no longer available.", 410, ErrorCodes.SOURCE_WITHDRAWN);
    }
    throw new AppError("No published guide was found.", 404, ErrorCodes.SOURCE_UNVERIFIED);
  },

  /** Every trust topic, including the ones nothing is approved for. */
  async claims() {
    const [rows, off] = await Promise.all([
      prisma.publicAletContentVersion.findMany({
        where: { ...publicNow(), content: { kind: "CLAIM" } },
        orderBy: [{ content: { displayRank: "asc" } }, { title: "asc" }],
        select: publicFields,
      }),
      disabledSwitches(),
    ]);
    const claims = rows.map((r) => present(r, off));
    return {
      topics: CLAIM_TOPICS.map((t) => {
        const own = claims.filter((c) => c.topic === t.id);
        return { ...t, status: own.length ? ("PUBLISHED" as const) : ("UNVERIFIED" as const), claims: own };
      }),
    };
  },

  async onboarding() {
    const [published, off] = await Promise.all([
      prisma.publicAletContent.findMany({
        where: { kind: "GUIDE", key: { in: ONBOARDING_ROUTES.map((r) => r.guideKey) }, versions: { some: publicNow() } },
        select: { key: true },
      }),
      disabledSwitches(),
    ]);
    const guides = new Set(published.map((p) => p.key));
    return {
      routes: ONBOARDING_ROUTES.map((r) => {
        const link = resolveLink(r.linkKey, off);
        // Reading about a feature and being able to start it are separate:
        // the guide can be published while the feature is off here.
        const available = CAPABILITIES[r.capability]!() && link !== null;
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

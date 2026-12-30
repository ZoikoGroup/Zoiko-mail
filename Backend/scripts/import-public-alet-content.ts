/**
 * Imports the starter wording for the public chatbot.
 *
 *   npm run alet:import            add missing items as DRAFTS (any environment)
 *   npm run alet:import -- --demo  also show them, unreviewed, on this computer
 *
 * --demo skips review, so it refuses to run against anything but a database on
 * this machine. Demo items have no reviewer recorded and the staff screen says
 * so. Items that already exist are left as they are, except that --demo puts the
 * new wording in place of demo wording that no person has written or reviewed.
 */
import { isDeepStrictEqual } from "node:util";
import { prisma, disconnectPrisma } from "../src/config/prisma.js";
import { env } from "../src/config/env.js";
import { contentBodySchema, createContentSchema } from "../src/modules/public-alet/public-alet.schema.js";
import { updateSearchIndex } from "../src/modules/public-alet/public-alet.index.js";
import { flatten } from "../src/modules/public-alet/public-alet.staff.service.js";
import { STARTER_CONTENT } from "./public-alet-starter-content.js";

const demo = process.argv.includes("--demo");
const host = new URL(env.DATABASE_URL).hostname;
if (demo && (env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host))) {
  console.error("--demo publishes wording nobody has approved, so it only runs against a local database.");
  process.exit(1);
}

let added = 0;
let shown = 0;
let renewed = 0;
for (const item of STARTER_CONTENT) {
  const { key, kind, topic, displayRank, ...w } = createContentSchema.parse(item);
  const status = demo ? "PUBLISHED" : "DRAFT";
  const existing = await prisma.publicAletContent.findUnique({ where: { key }, include: { versions: true } });
  if (!existing) {
    await prisma.$transaction(async (tx) => {
      const content = await tx.publicAletContent.create({ data: { key, kind, topic, displayRank } });
      await tx.publicAletContentVersion.create({
        data: {
          contentId: content.id,
          version: 1,
          title: w.title,
          summary: w.summary,
          body: w.body,
          searchText: flatten(kind, w),
          evidence: w.evidence,
          owner: w.owner,
          requires: w.requires,
          status,
          ...(demo ? { publishedAt: new Date() } : {}),
        },
      });
      await tx.publicAletAuditEvent.create({
        data: { eventType: demo ? "DEMO_PUBLISHED_UNREVIEWED" : "CONTENT_IMPORTED", contentKey: key, version: 1 },
      });
    });
    added += 1;
    if (demo) shown += 1;
    continue;
  }
  const only = existing.versions.length === 1 ? existing.versions[0] : undefined;
  if (demo && only?.status === "DRAFT" && only.createdByUserId === null) {
    await prisma.$transaction([
      prisma.publicAletContentVersion.update({ where: { id: only.id }, data: { status: "PUBLISHED", publishedAt: new Date() } }),
      prisma.publicAletAuditEvent.create({ data: { eventType: "DEMO_PUBLISHED_UNREVIEWED", contentKey: key, version: 1 } }),
    ]);
    shown += 1;
    continue;
  }
  const latest = existing.versions.sort((a, b) => b.version - a.version)[0];
  const untouched = existing.versions.every((v) => v.createdByUserId === null && v.submittedByUserId === null && v.approvedAt === null);
  if (!demo || !untouched || latest?.status !== "PUBLISHED" || (kind !== "GUIDE" && kind !== "CLAIM")) continue;
  const same =
    latest.title === w.title && latest.summary === w.summary && latest.evidence === w.evidence &&
    isDeepStrictEqual(contentBodySchema.parse(latest.body), contentBodySchema.parse(w.body));
  if (same) continue;
  const version = latest.version + 1;
  await prisma.$transaction([
    prisma.publicAletContentVersion.update({ where: { id: latest.id }, data: { status: "SUPERSEDED" } }),
    prisma.publicAletContentVersion.create({
      data: {
        contentId: existing.id, version, title: w.title, summary: w.summary, body: w.body, searchText: flatten(kind, w),
        evidence: w.evidence, owner: w.owner, requires: w.requires, status: "PUBLISHED", publishedAt: new Date(),
      },
    }),
    prisma.publicAletAuditEvent.create({ data: { eventType: "DEMO_PUBLISHED_UNREVIEWED", contentKey: key, version } }),
  ]);
  renewed += 1;
}

console.log(`${added} added, ${STARTER_CONTENT.length - added} already there.${demo ? ` ${shown} shown without review, ${renewed} given new wording (local demo).` : " All new items are drafts."}`);
if (demo) console.log(`${await updateSearchIndex()} added to the search index.`);
await disconnectPrisma();

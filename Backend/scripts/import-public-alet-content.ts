/**
 * Imports the starter wording for the public chatbot.
 *
 *   npm run alet:import            add missing items as DRAFTS (any environment)
 *   npm run alet:import -- --demo  also show them, unreviewed, on this computer
 *
 * --demo skips review, so it refuses to run against anything but a database on
 * this machine. Demo items have no reviewer recorded and the staff screen says
 * so. Items that already exist are left as they are.
 */
import { prisma, disconnectPrisma } from "../src/config/prisma.js";
import { env } from "../src/config/env.js";
import { createContentSchema } from "../src/modules/public-alet/public-alet.schema.js";
import { STARTER_CONTENT } from "./public-alet-starter-content.js";

const demo = process.argv.includes("--demo");
const host = new URL(env.DATABASE_URL).hostname;
if (demo && (env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host))) {
  console.error("--demo publishes wording nobody has approved, so it only runs against a local database.");
  process.exit(1);
}

let added = 0;
let shown = 0;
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
          searchText: [w.title, w.summary, ...w.body.paragraphs, ...w.body.background, ...w.body.steps, w.body.warning ?? "", ...w.body.aliases].filter(Boolean).join("\n"),
          evidence: w.evidence,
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
  }
}

console.log(`${added} added, ${STARTER_CONTENT.length - added} already there.${demo ? ` ${shown} shown without review (local demo).` : " All new items are drafts."}`);
await disconnectPrisma();

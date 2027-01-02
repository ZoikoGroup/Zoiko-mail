import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { logger } from "../../config/logger.js";
import { embedder, likeExamples } from "./public-alet.embedding.js";
import { contentBodySchema, type ContentBody } from "./public-alet.schema.js";

/**
 * The search index of the public chatbot: each published guide and trust
 * statement in short passages. The database refuses a passage of anything that
 * is not published, and removes them when it is withdrawn or replaced.
 */
const LONGEST = 600;

/** Short passages, each under its title so that it makes sense alone. */
export function passagesOf(title: string, summary: string, body: ContentBody): string[] {
  const parts = [`${summary}\n${body.aliases.join(", ")}`];
  for (const texts of [body.paragraphs, body.steps, body.background, body.warning ? [body.warning] : []]) {
    let current = "";
    for (const text of texts) {
      if (current && current.length + text.length > LONGEST) {
        parts.push(current);
        current = "";
      }
      current += current ? ` ${text}` : text;
    }
    if (current) parts.push(current);
  }
  return parts.map((part) => `${title}\n${part}`.trim());
}

async function addMissing(): Promise<number> {
  const model = await embedder();
  if (!model) return 0;
  // Passages of an earlier model are of no use to this one.
  await prisma.$executeRaw`DELETE FROM public_alet_search_passages WHERE embedding_model <> ${model.id}`;
  const missing = await prisma.$queryRaw<Array<{ id: string; key: string; version: number; title: string; summary: string; body: unknown }>>`
    SELECT v.id, c.key, v.version, v.title, v.summary, v.body
    FROM public_alet_content_versions v
    JOIN public_alet_content c ON c.id = v.content_id
    WHERE v.status = 'PUBLISHED' AND c.kind IN ('GUIDE', 'CLAIM')
      AND NOT EXISTS (SELECT 1 FROM public_alet_search_passages p WHERE p.version_id = v.id)`;
  let added = 0;
  for (const { id, key, version, title, summary, body } of missing) {
    try {
      const texts = passagesOf(title, summary, contentBodySchema.parse(body));
      const vectors = await model.passages(texts);
      const rows = texts.map((text, i) => Prisma.sql`(${id}::uuid, ${i}, ${text}, ${vectors[i]!}::real[], ${model.id})`);
      await prisma.$transaction(async (tx) => {
        const stored = await tx.$executeRaw`
          INSERT INTO public_alet_search_passages (version_id, position, text, embedding, embedding_model)
          VALUES ${Prisma.join(rows)} ON CONFLICT DO NOTHING`;
        if (stored > 0) await tx.publicAletAuditEvent.create({ data: { eventType: "CONTENT_INDEXED", contentKey: key, version, reason: model.id } });
      });
      added += 1;
    } catch (error) {
      // Withdrawn while it was being read, or one bad item: the rest go on.
      logger.warn({ err: error, key }, "Public chatbot: an item was not indexed");
    }
  }
  if (added) logger.info({ added }, "Public chatbot: search index updated");
  return added;
}

let running: Promise<number> = Promise.resolve(0);

/** Indexes whatever is published and not indexed yet. One run at a time. */
export function updateSearchIndex(): Promise<number> {
  running = running.catch(() => 0).then(addMissing);
  return running;
}

/** For callers that must not wait or fail: search by words covers the gap. */
export function updateSearchIndexSoon(): void {
  void likeExamples("hello"); // makes them ready, so the first visitor does not wait
  updateSearchIndex().catch((error: unknown) => logger.error({ err: error }, "Public chatbot: the search index could not be updated"));
}

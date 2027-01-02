import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { EXAMPLES } from "./public-alet.examples.js";

/**
 * Turns text into numbers that stand for its meaning, for the public chatbot's
 * search. The model is a small open one that runs inside this process: no
 * question leaves the server to be searched for, and nothing is downloaded
 * while it runs. `npm run alet:model` puts the files in place; without them
 * search works by words alone.
 */
export interface Embedder {
  /** Stored with every passage: vectors of different models cannot be compared. */
  id: string;
  passages(texts: string[]): Promise<number[][]>;
  query(text: string): Promise<number[]>;
  /** Example questions by where they lead. Left out, questions are not compared with any. */
  examples?: Record<string, string>;
}

const NAME = "Xenova/bge-small-en-v1.5";
/** What this model expects in front of a question, but not of a passage. */
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
const folder = () => resolve(process.cwd(), "models");

async function load(): Promise<Embedder | null> {
  if (!existsSync(join(folder(), NAME, "onnx", "model_quantized.onnx"))) {
    logger.info("Public chatbot: no search model here (npm run alet:model), so search uses words only");
    return null;
  }
  const { env: settings, pipeline } = await import("@huggingface/transformers");
  settings.allowRemoteModels = false;
  settings.useFSCache = false;
  settings.localModelPath = folder();
  const run = await pipeline("feature-extraction", NAME, { dtype: "q8", device: "cpu" });
  const vectors = async (texts: string[]) => (await run(texts, { pooling: "cls", normalize: true })).tolist() as number[][];
  return { id: "bge-small-en-v1.5-q8", passages: vectors, query: async (text) => (await vectors([QUERY_PREFIX + text]))[0]!, examples: EXAMPLES };
}

let loaded: Promise<Embedder | null> | null = null;

/** Null when there is no model, which is an ordinary way to run. */
export function embedder(): Promise<Embedder | null> {
  // Tests say which one they want, so they never depend on a downloaded file.
  if (env.NODE_ENV === "test") return loaded ?? Promise.resolve(null);
  loaded ??= load().catch((error: unknown) => {
    logger.error({ err: error }, "Public chatbot: the search model could not be loaded, so search uses words only");
    return null;
  });
  return loaded;
}

export function setEmbedderForTests(replacement: Embedder | null): void {
  if (env.NODE_ENV !== "test") throw new Error("setEmbedderForTests is for tests only");
  loaded = replacement && Promise.resolve(replacement);
}

type Example = { leadsTo: string; vector: number[] };
const compared = new WeakMap<Embedder, Promise<Example[]>>();

/** The example questions as numbers: worked out once and kept in memory. */
function examplesOf(model: Embedder): Promise<Example[]> {
  const ready = compared.get(model) ?? (async () => {
    const all = Object.entries(model.examples ?? {}).flatMap(([places, line]) => line.split(" | ").map((question) => ({ leadsTo: places.split(" ")[0]!, question })));
    const done: Example[] = [];
    for (let i = 0; i < all.length; i += 32) {
      const batch = all.slice(i, i + 32);
      const vectors = await model.passages(batch.map((e) => e.question));
      done.push(...batch.map(({ leadsTo }, j) => ({ leadsTo, vector: vectors[j]! })));
    }
    return done;
  })();
  compared.set(model, ready);
  ready.catch(() => compared.delete(model));
  return ready;
}

/** Below this, a question is not like any of the examples. */
const ALIKE = 0.72;

/** Guide keys and "@" screens whose example questions are most like this one, most alike first. */
export async function likeExamples(question: string): Promise<Array<{ leadsTo: string; closeness: number }>> {
  try {
    const model = await embedder();
    if (!model?.examples || !question.trim()) return [];
    const [examples, [asked]] = [await examplesOf(model), await model.passages([question.trim()])];
    const best = new Map<string, number>();
    for (const { leadsTo, vector } of examples) {
      const closeness = vector.reduce((sum, n, i) => sum + n * asked![i]!, 0);
      if (closeness >= ALIKE && closeness > (best.get(leadsTo) ?? 0)) best.set(leadsTo, closeness);
    }
    return [...best].map(([leadsTo, closeness]) => ({ leadsTo, closeness })).sort((a, b) => b.closeness - a.closeness);
  } catch (error) {
    // The other searches still work, so nobody is turned away for this.
    logger.error({ err: error }, "Public chatbot: comparing with the example questions failed");
    return [];
  }
}

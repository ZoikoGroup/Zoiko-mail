import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";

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
  return { id: "bge-small-en-v1.5-q8", passages: vectors, query: async (text) => (await vectors([QUERY_PREFIX + text]))[0]! };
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

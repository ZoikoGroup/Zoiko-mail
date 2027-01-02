import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";

/**
 * Reads the chatbot's answers aloud with one clear female voice, the same in
 * every browser. The model is a small open one that runs on this server, so an
 * answer is sent to no one to be spoken. `npm run alet:model` puts the files in
 * place; without them the chat uses the voices of the visitor's own browser.
 */
export type Speaker = (text: string) => Promise<Buffer>;

const MODEL = join("onnx-community", "Kokoro-82M-v1.0-ONNX", "onnx", "model_quantized.onnx");
/** Said at once or waiting, for all visitors together. */
const MOST_WAITING = 8;
/** The first one also waits for the voice to load, which a busy computer does slowly. */
const LONGEST_MS = 60_000;
/** The voice takes about 500 MB of memory, which is given back when unused. */
const IDLE_MS = 15 * 60_000;
const MOST_KEPT_BYTES = 40_000_000;

let forTests: Speaker | null = null;
export const setSpeakerForTests = (speaker: Speaker | null) => void (forTests = speaker);

let present: boolean | null = null;
/** Whether this server has the voice. */
export function hasClearVoice(): boolean {
  if (env.NODE_ENV === "test") return forTests !== null;
  return (present ??= existsSync(join(resolve(process.cwd(), "models"), MODEL)));
}

interface Waiting {
  done: (sound: Buffer) => void;
  failed: () => void;
  timer: NodeJS.Timeout;
}
let child: ChildProcess | null = null;
let idle: NodeJS.Timeout | undefined;
let last = 0;
const waiting = new Map<number, Waiting>();
const unavailable = () => new AppError("Reading aloud is not available right now.", 503, ErrorCodes.SERVICE_TEMP_UNAVAILABLE);

function stop(from: ChildProcess) {
  if (child !== from) return;
  child = null;
  clearTimeout(idle);
  from.kill();
  for (const { failed } of [...waiting.values()]) failed();
}

function start(): ChildProcess {
  clearTimeout(idle);
  if (!child) {
    const here = fileURLToPath(import.meta.url);
    // It needs none of this server's settings, so it is given none of its secrets.
    const kept = ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"];
    const made = fork(here.replace(/\.(ts|js)$/, ".worker.$1"), [], {
      serialization: "advanced",
      stdio: "ignore",
      env: Object.fromEntries(kept.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))) as NodeJS.ProcessEnv,
    });
    made.on("message", ({ id, sound }: { id: number; sound?: Uint8Array }) => {
      const one = waiting.get(id);
      if (sound) one?.done(Buffer.from(sound));
      else one?.failed();
    });
    made.on("error", () => stop(made));
    made.on("exit", (code) => {
      if (child === made) logger.error({ code }, "Public chatbot: the voice stopped, so browsers use their own");
      stop(made);
    });
    child = made;
  }
  const running = child;
  idle = setTimeout(() => stop(running), IDLE_MS);
  idle.unref();
  return running;
}

const speak: Speaker = (text) =>
  new Promise((resolve, reject) => {
    if (waiting.size >= MOST_WAITING) return reject(unavailable());
    const running = start();
    const id = ++last;
    const end = () => {
      clearTimeout(waiting.get(id)?.timer);
      waiting.delete(id);
    };
    const failed = () => {
      end();
      reject(unavailable());
    };
    // Stuck: the next one gets a fresh start.
    const timer = setTimeout(() => stop(running), LONGEST_MS);
    waiting.set(id, { done: (sound) => (end(), resolve(sound)), failed, timer });
    running.send({ id, text }, (error) => error && failed());
  });

/** As a person would say it. */
export const spoken = (text: string) =>
  text
    .replace(/(\S)@(\S+?)([.,;:!?)]*)(?=\s|$)/g, (_all, name: string, place: string, after: string) => `${name} at ${place.replaceAll(".", " dot ")}${after}`)
    .replace(/™|®/g, "")
    .replace(/\s*[→›»]\s*/g, ", then ")
    .replace(/\s+/g, " ")
    .trim();

// Published guides are read again and again. In memory only.
const kept = new Map<string, Promise<Buffer>>();
const sizes = new Map<string, number>();

export function say(text: string): Promise<Buffer> {
  if (!hasClearVoice()) return Promise.reject(unavailable());
  const words = spoken(text);
  const had = kept.get(words);
  if (had) {
    // The latest used is the last to go.
    kept.delete(words);
    kept.set(words, had);
    return had;
  }
  const sound = (forTests ?? speak)(words);
  kept.set(words, sound);
  sound.then(
    (made) => {
      sizes.set(words, made.length);
      let total = [...sizes.values()].reduce((a, b) => a + b, 0);
      for (const old of kept.keys()) {
        if (total <= MOST_KEPT_BYTES) break;
        total -= sizes.get(old) ?? 0;
        sizes.delete(old);
        kept.delete(old);
      }
    },
    () => kept.delete(words)
  );
  return sound;
}

/** Starts the voice ahead of the first answer, which takes a few seconds. */
export function warmVoice() {
  if (hasClearVoice() && !forTests) start();
}

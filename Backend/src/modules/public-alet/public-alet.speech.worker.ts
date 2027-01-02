import { constants, setPriority } from "node:os";
import { resolve } from "node:path";
import { KokoroTTS } from "kokoro-js";
import { AutoTokenizer, StyleTextToSpeech2Model, env as settings } from "@huggingface/transformers";

/**
 * Turns text into speech, in a process of its own: see public-alet.speech.ts.
 * The voice library changes how its process handles errors and keeps the
 * processor busy, and neither may happen to the API.
 */
const NAME = "onnx-community/Kokoro-82M-v1.0-ONNX";
/** A clear American woman's voice, the library's best rated. */
const VOICE = "af_heart";

settings.allowRemoteModels = false;
settings.useFSCache = false;
settings.localModelPath = resolve(process.cwd(), "models");
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Not allowed everywhere, and only a courtesy to the API.
}

/** 16-bit mono WAV, which every browser can play. */
function wav(samples: Float32Array, rate: number): Buffer {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return out;
}

/** More are no faster, and would be taken from the API. */
const THREADS = 4;
const load = async () => {
  const model = await StyleTextToSpeech2Model.from_pretrained(NAME, { dtype: "q8", device: "cpu", session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 } });
  return new KokoroTTS(model as never, (await AutoTokenizer.from_pretrained(NAME)) as never);
};
const voice = load();
// One at a time, in the order they came.
let turn: Promise<unknown> = voice.catch(() => process.exit(1));
process.on("message", ({ id, text }: { id: number; text: string }) => {
  turn = turn.then(async () => {
    try {
      const { audio, sampling_rate } = (await (await voice).generate(text, { voice: VOICE, speed: 0.95 })) as unknown as { audio: Float32Array; sampling_rate: number };
      process.send?.({ id, sound: wav(audio, sampling_rate) });
    } catch {
      // Nothing about the text: it goes in no log.
      process.send?.({ id });
    }
  });
});
process.on("disconnect", () => process.exit(0));

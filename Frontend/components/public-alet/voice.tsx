"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { Square, Volume2 } from "lucide-react";
import { speech } from "./api";
import type { Turn, ViewContext } from "./parts";
import s from "./public-alet.module.css";
import { t } from "./text";

/**
 * Speaking a question, with what the browser already has, and hearing the
 * answer: in the server's own clear voice, or else the browser's. No sound ever reaches Zoiko Mail: the browser gives this page only the
 * words, and those are treated exactly like typed ones.
 */
const LANGUAGE = "en-US";

interface Heard {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((event: Heard) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type Speaking = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const recognizer = () => (window as unknown as Speaking).SpeechRecognition ?? (window as unknown as Speaking).webkitSpeechRecognition;

/** Not in every browser: Firefox has none, and the button is not shown there. */
export const canListen = () => typeof window !== "undefined" && Boolean(recognizer());
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

export interface Listening {
  /** Finishes, using what was heard so far. */
  finish: () => void;
  /** Gives up. Nothing more is reported. */
  cancel: () => void;
}

/** Listens to one question. `onEnd` gets the words, or what went wrong. */
export function listen(onWords: (words: string) => void, onEnd: (words: string, problem: string) => void): Listening {
  const Recognizer = recognizer()!;
  const ear = new Recognizer();
  let words = "";
  let problem = "";
  let over = false;
  let finished = false;
  ear.lang = LANGUAGE;
  ear.interimResults = true;
  ear.onresult = ({ results }) => {
    if (over) return;
    words = Array.from(results, (r) => r[0]!.transcript).join("").replace(/\s+/g, " ").trim();
    onWords(words);
  };
  ear.onerror = ({ error }) => {
    const known: Record<string, string> = { "not-allowed": t.voice.blocked, "service-not-allowed": t.voice.blocked, "audio-capture": t.voice.noMicrophone, "no-speech": t.voice.nothing };
    problem = error === "aborted" ? "" : (known[error] ?? t.voice.failed);
  };
  ear.onend = () => {
    if (over) return;
    over = true;
    // Stopped by hand before anything was said: that is no problem to report.
    onEnd(words, finished && !words ? "" : problem || (words ? "" : t.voice.nothing));
  };
  const cancel = () => {
    if (over) return;
    over = true;
    ear.abort();
  };
  ear.start();
  const finish = () => {
    finished = true;
    ear.stop();
  };
  return { finish, cancel };
}

// One voice for the whole page, so two answers never talk over each other.
let reading: number | null = null;
/** Asked for, but not heard yet. */
let preparing = false;
const watching = new Set<() => void>();
function nowReading(id: number | null, soon = false) {
  reading = id;
  preparing = soon;
  watching.forEach((tell) => tell());
}
const watch = (tell: () => void) => {
  watching.add(tell);
  return () => void watching.delete(tell);
};

export function stopReading() {
  if (reading === null) return;
  nowReading(null);
  silence();
}

/** Everything that may be heard, or is about to be. */
function silence() {
  fetching?.abort();
  playing.splice(0).forEach((part) => part.stop());
  if (canSpeak()) window.speechSynthesis.cancel();
}

// The server's voice. Played this way, sentences follow each other without a
// gap, and a browser that was given one press lets the rest play.
let output: AudioContext | null = null;
let fetching: AbortController | null = null;
const playing: AudioBufferSourceNode[] = [];
export const canPlay = () => typeof window !== "undefined" && "AudioContext" in window;

function unlock() {
  output ??= new AudioContext();
  if (output.state !== "running") void output.resume().catch(() => undefined);
  return output;
}
/** Called from a press of a button, ahead of the answer. */
export function readyVoice() {
  if (!canPlay()) return;
  unlock();
  warm();
}
let warmed = false;
function warm() {
  if (warmed) return;
  warmed = true;
  void speech("").catch(() => undefined);
}

/** Short enough to be heard soon, and never cut inside a sentence that fits. */
export function pieces(lines: string[], most = 220): string[] {
  return lines.flatMap((line) => {
    const out: string[] = [];
    for (const sentence of line.split(/(?<=[.!?…])\s+(?=\S)/)) {
      // "Step 2." and other very short ones go with what follows.
      if (out.length && (out[out.length - 1]!.length < 12 || out[out.length - 1]!.length + sentence.length < 60)) out[out.length - 1] += ` ${sentence}`;
      else out.push(sentence);
    }
    return out.flatMap((sentence) => {
      const parts: string[] = [];
      let rest = sentence;
      while (rest.length > most) {
        const at = Math.max(rest.lastIndexOf(", ", most), rest.lastIndexOf("; ", most));
        const cut = at > 40 ? at + 1 : rest.lastIndexOf(" ", most) > 40 ? rest.lastIndexOf(" ", most) : most;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      return rest ? [...parts, rest] : parts;
    });
  });
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Never more than this is asked for ahead of what is heard. */
const AHEAD_S = 15;

async function readClearly(id: number, lines: string[]) {
  silence();
  const todo = pieces(lines);
  if (todo.length === 0) return;
  nowReading(id, true);
  const sound = unlock();
  const { signal } = (fetching = new AbortController());
  let end = 0;
  let next = 0;
  try {
    for (; next < todo.length; next += 1) {
      const data = await sound.decodeAudioData(await speech(todo[next]!, signal));
      // Still not allowed to play, so it would stay silent.
      for (let tries = 0; sound.state !== "running" && tries < 10; tries += 1) await pause(50);
      if (signal.aborted) return;
      if (sound.state !== "running") throw new Error("blocked");
      const part = sound.createBufferSource();
      part.buffer = data;
      part.connect(sound.destination);
      const from = Math.max(sound.currentTime + 0.03, end);
      part.start(from);
      if (preparing) nowReading(id);
      end = from + data.duration;
      playing.push(part);
      part.onended = () => void (playing.includes(part) && playing.splice(playing.indexOf(part), 1));
      while (next < todo.length - 1 && end - sound.currentTime > AHEAD_S && !signal.aborted) await pause(200);
    }
  } catch {
    // The rest is read by the browser, below.
  }
  while (!signal.aborted && playing.length && end > sound.currentTime) await pause(50);
  if (signal.aborted || reading !== id) return;
  if (next >= todo.length) return nowReading(null);
  // Only a voice on this device: people were told the text is sent to no one.
  if (canSpeak()) await read(id, todo.slice(next), true);
  else nowReading(null);
}

/**
 * Female voices by name, clearest first: browsers do not say which is which.
 * Edge's natural ones, Apple's, Google's, then the ones Windows always has.
 */
const FEMALE = [/\b(?:Ava|Aria|Jenny|Emma|Michelle|Ana)\b.*Natural/i, /\b(?:Ava|Samantha|Allison|Susan|Zoe|Joelle|Nicky)\b/i, /Google US English/i, /\bZira\b/i, /\bfemale\b/i, /\b(?:Sonia|Libby|Neerja|Natasha|Clara)\b.*Natural/i, /\b(?:Hazel|Susan|Heera|Karen|Moira|Tessa|Serena|Kate)\b/i];

export function clearFemale(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const english = voices.filter((v) => /^en\b/i.test(v.lang));
  for (const name of FEMALE) {
    const found = english.filter((v) => name.test(v.name));
    if (found.length) return found.find((v) => v.lang.replace("_", "-") === LANGUAGE) ?? found[0];
  }
  return english.find((v) => v.lang.replace("_", "-") === LANGUAGE) ?? english[0];
}

/** Browsers load their voices late, the first time they are asked for. */
async function voicesReady(): Promise<SpeechSynthesisVoice[]> {
  const speech = window.speechSynthesis;
  for (let tries = 0; tries < 10 && speech.getVoices().length === 0; tries += 1) await new Promise((r) => setTimeout(r, 100));
  return speech.getVoices();
}

async function read(id: number, sentences: string[], onDevice = false) {
  silence();
  if (sentences.length === 0) return;
  nowReading(id);
  const voices = await voicesReady();
  const voice = clearFemale(onDevice ? voices.filter((v) => v.localService) : voices);
  // Stopped, or another answer chosen, in the meantime.
  if (reading !== id) return;
  if (onDevice && !voice) return nowReading(null);
  // One at a time: some browsers go silent in the middle of a long text.
  sentences.forEach((sentence, i) => {
    const part = new SpeechSynthesisUtterance(sentence);
    part.lang = voice?.lang ?? LANGUAGE;
    if (voice) part.voice = voice;
    // A little slower than usual, so that every word is clear.
    part.rate = 0.95;
    const done = () => reading === id && i === sentences.length - 1 && nowReading(null);
    part.onend = done;
    part.onerror = done;
    window.speechSynthesis.speak(part);
  });
}

/** The answer's own words, in order. Labels and source numbers are for the eye. */
export function wordsOf(answer: Element): string[] {
  // Its own paragraphs only: the whole conversation is a list as well.
  const inside = (el: HTMLElement) => {
    const outer = el.parentElement!.closest("p, li");
    return outer !== null && answer.contains(outer);
  };
  const lines = Array.from(answer.querySelectorAll<HTMLElement>("p, li")).filter((el) => !el.closest("[data-unread]") && !inside(el));
  return lines.flatMap((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("[data-unread]").forEach((x) => x.remove());
    const text = (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) return [];
    const list = el.parentElement;
    const step = el.tagName === "LI" && list?.tagName === "OL" ? t.voice.step((list as HTMLOListElement).start + Array.from(list.children).indexOf(el)) : "";
    return [`${step}${text}`];
  });
}

/** "Read aloud" for one answer. A question that was spoken is answered aloud at once. */
export function ReadAloud({ ctx, turn }: { ctx: ViewContext; turn: Turn }) {
  const button = useRef<HTMLButtonElement>(null);
  const on = useSyncExternalStore(watch, () => reading === turn.id, () => false);
  const soon = useSyncExternalStore(watch, () => reading === turn.id && preparing, () => false);
  const start = () => {
    const answer = button.current?.closest("[data-turn]")?.querySelector(`.${s.said}`);
    if (answer) void (config.clearVoice ? readClearly : read)(turn.id, wordsOf(answer));
  };
  const { saved, prefs, config } = ctx;
  // Asked for early, so that they are there when the button is pressed.
  useEffect(() => void (config.clearVoice ? warm() : canSpeak() && window.speechSynthesis.getVoices()), [config.clearVoice]);
  const first = useRef(start);
  first.current = start;
  useEffect(() => {
    const id = `read:${turn.id}`;
    const soon = setTimeout(() => {
      if (!turn.spoken || saved.has(id)) return;
      saved.set(id, true);
      if (!prefs.quiet) first.current();
    }, 0);
    return () => clearTimeout(soon);
    // Only when the answer appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => void (reading === turn.id && stopReading()), [turn.id]);
  return (
    <button ref={button} type="button" className={`${s.link} ${s.aloud}`} onClick={() => (on ? stopReading() : start())}>
      {on ? <Square size={14} aria-hidden /> : <Volume2 size={16} aria-hidden />} {soon ? t.voice.preparing : on ? t.voice.stopReading : t.voice.read}
    </button>
  );
}

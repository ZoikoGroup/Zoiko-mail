import type { Turn } from "./parts";

/**
 * Earlier conversations, kept in the visitor's own browser for a year after
 * their last question. They are never sent anywhere to be kept. Only answered
 * questions are written down: no forms, no unsent words, no session codes.
 *
 * Every step may fail (private windows, a full or blocked store). The chat
 * then works as before, with a history that ends with the page.
 */
const KEY = "zoiko-alet-history";
/** Inside the mail app each person has a history of their own, apart from the public one. */
const placeOf = (person?: string) => (person ? `${KEY}:${person}` : KEY);
/** Raised when the shape changes, so that an old one is dropped and not misread. */
const SHAPE = 1;
export const HISTORY_DAYS = 365;
export const MAX_CHATS = 200;

export interface StoredTurn extends Pick<Turn, "question" | "guide" | "earlier"> {
  at: number;
  answer: unknown;
}
export interface StoredChat {
  uid: string;
  title: string;
  /** When its last question was asked. The year is counted from here. */
  at: number;
  turns: StoredTurn[];
}

const fresh = (chat: StoredChat) => chat.at > Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000;
const isChat = (c: unknown): c is StoredChat => {
  const chat = c as StoredChat | null;
  return (
    typeof chat?.uid === "string" && typeof chat.title === "string" && typeof chat.at === "number" && Array.isArray(chat.turns) && chat.turns.length > 0 &&
    chat.turns.every((x) => typeof x?.question === "string" && typeof x.at === "number" && typeof (x.answer as { type?: unknown } | null)?.type === "string")
  );
};

function stored(place: string): unknown[] {
  const held = JSON.parse(localStorage.getItem(place) ?? "null") as { shape?: number; chats?: unknown[] } | null;
  return held?.shape === SHAPE && Array.isArray(held.chats) ? held.chats : [];
}

function write(place: string, chats: StoredChat[]): void {
  // A full store makes room by letting the oldest go.
  for (let keep = chats.length; keep > 0; keep = Math.floor(keep / 2)) {
    try {
      localStorage.setItem(place, JSON.stringify({ shape: SHAPE, chats: chats.slice(0, keep) }));
      return;
    } catch {
      // Tried again with fewer.
    }
  }
}

/** Newest first. What is over a year old is deleted here. */
export function readHistory(person?: string): StoredChat[] {
  const place = placeOf(person);
  try {
    const all = stored(place);
    const chats = all.filter(isChat).filter(fresh);
    if (chats.length === 0) localStorage.removeItem(place);
    else if (chats.length < all.length) write(place, chats);
    return chats;
  } catch {
    return [];
  }
}

/** Adds these to what is there, which another tab may have written. */
export function saveHistory(chats: StoredChat[], person?: string): void {
  if (chats.length === 0) return;
  try {
    const all = new Map(readHistory(person).map((c) => [c.uid, c]));
    for (const chat of chats) if ((all.get(chat.uid)?.at ?? 0) <= chat.at) all.set(chat.uid, chat);
    write(placeOf(person), Array.from(all.values()).filter(fresh).sort((a, b) => b.at - a.at).slice(0, MAX_CHATS));
  } catch {
    // Kept until the page closes, as without this.
  }
}

export function clearHistory(person?: string): void {
  try {
    localStorage.removeItem(placeOf(person));
    // Said on its own, because a tab may hold things that were never written down.
    const sign = `${placeOf(person)}:cleared`;
    localStorage.setItem(sign, String(Date.now()));
    localStorage.removeItem(sign);
  } catch {
    // Nothing could be written there either.
  }
}

/** The theme chosen in the chat: one for the public pages, one for the mail app. */
const themePlace = (inApp?: boolean) => (inApp ? "zoiko-alet-theme:app" : "zoiko-alet-theme");

export function readTheme(inApp?: boolean): "dark" | "light" | null {
  try {
    const kept = localStorage.getItem(themePlace(inApp));
    return kept === "dark" || kept === "light" ? kept : null;
  } catch {
    return null;
  }
}

/** Null forgets the choice. Where nothing can be kept, it lasts for this visit. */
export function saveTheme(theme: "dark" | "light" | null, inApp?: boolean): void {
  try {
    if (theme) localStorage.setItem(themePlace(inApp), theme);
    else localStorage.removeItem(themePlace(inApp));
  } catch {
    // As above.
  }
}

/** An answer as it may be shown again much later. */
export function answerToKeep(answer: unknown): unknown {
  // Rating needs the session that asked, and an incident passes.
  const { ref: _ref, incident: _incident, ...rest } = answer as Record<string, unknown>;
  return rest;
}

/** Calls back when "End and clear" is chosen in another tab. */
export function onHistoryCleared(then: () => void, person?: string): () => void {
  const heard = (event: StorageEvent) => {
    if (event.key === `${placeOf(person)}:cleared` && event.newValue !== null) then();
  };
  window.addEventListener("storage", heard);
  return () => window.removeEventListener("storage", heard);
}

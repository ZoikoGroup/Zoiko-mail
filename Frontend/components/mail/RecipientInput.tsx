"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Users, X } from "lucide-react";
import { useContactSummary } from "@/lib/contacts-hooks";
import { useRecipientSuggestions } from "@/lib/mail-hooks";
import type { RecipientSuggestion } from "@/lib/mail-api";

// Deliberately loose — this only gates what turns free text into a chip; the
// backend is the real validator. What it does rule out is anything that only
// ever surrounds or separates addresses (whitespace, < > " ' ( ) , ; : [ ] and
// backslashes), so a chip can't carry the brackets of "Name <address>". An
// apostrophe is still fine inside the part before the @ (o'brien@…), as the
// backend allows, and the domain has to end in a dot and two or more
// characters, so "sam@x.c" isn't taken for a whole address.
const LOOKS_LIKE_EMAIL =
  /^[^\s@<>"'(),;:[\]\\]+(?:'[^\s@<>"'(),;:[\]\\]+)*@[^\s@<>"'(),;:[\]\\]+\.[^\s@<>"'(),;:[\]\\.]{2,}$/;
/** How long typing pauses before the server is asked. */
const DEBOUNCE_MS = 150;
/** Suggestions shown at once. */
const MAX_SHOWN = 8;
/** Contact groups shown above them. */
const MAX_GROUPS = 3;
/** A longer list of chips is folded to the first ten and "+N more". */
const FOLD_ABOVE = 15;
const FOLDED_TO = 10;

/** A row of the list: a contact group, or a person from the mail history. */
type Option =
  | { kind: "group"; key: string; name: string; count: number }
  | { kind: "person"; key: string; person: RecipientSuggestion };

function initialsFor(name: string | null, email: string) {
  const words = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return email.slice(0, 2).toUpperCase();
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** `text` with the first case-insensitive occurrence of `term` emphasised. */
function Highlighted({ text, term }: { text: string; term: string }) {
  const at = term ? text.toLowerCase().indexOf(term) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-semibold text-[var(--ink)]">{text.slice(at, at + term.length)}</mark>
      {text.slice(at + term.length)}
    </>
  );
}

/** Whether a suggestion fetched for a shorter prefix still fits what is typed now. */
function matches(s: RecipientSuggestion, term: string) {
  return s.email.toLowerCase().includes(term) || (s.name?.toLowerCase().includes(term) ?? false);
}

/** `text` cut at each comma or semicolon that isn't inside double quotes, as in "Doe, Jane". */
function splitOutsideQuotes(text: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if ((ch === "," || ch === ";") && !quoted) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * A word as it reads as an address on its own: without the quotes, brackets
 * or parentheses round it, a full stop after it, or "mailto:" in front.
 */
function unwrap(word: string): string {
  const plain = word.trim().replace(/^["'<([]+|["'>)\].]+$/g, "");
  return /^mailto:/i.test(plain) ? plain.slice("mailto:".length).split("?")[0] : plain;
}

/**
 * What stays of text with no complete address in it: all of it, as typed,
 * except separators in front and commas or semicolons at the end.
 */
function keepAsTyped(text: string): string {
  const kept = text.replace(/^[\s,;>]+/, "");
  const end = /[,;]+$/.exec(kept);
  if (!end) return kept;
  const before = kept.slice(0, end.index);
  // After an open quote ("Doe,) the comma is part of the name being typed.
  return before.split('"').length % 2 === 1 ? before : kept;
}

/**
 * Reads the addresses out of the field's text: `emails` become chips, `rest`
 * stays in the field.
 *
 * While the person types (`finished` false), the last word is still being
 * written unless a space, comma, semicolon or ">" follows it, so it is never
 * taken, even when it already looks whole ("sam@x.co" on the way to
 * "sam@x.com"). A paste, Enter and leaving the field are finished: every
 * complete address counts, the last one too.
 *
 * Commas and semicolons separate recipients, except inside double quotes. In
 * `Name <address>` the address is taken and the name dropped. Any other word
 * counts without the quotes, brackets, parentheses, full stop or "mailto:"
 * round it, and the words that aren't addresses stay in the field, one space
 * apart. When nothing is complete the text stays exactly as typed ("Sam " on
 * the way to "Sam Stone" keeps its space), less separators in front and
 * commas or semicolons at the end.
 */
function parseRecipients(text: string, finished: boolean): { emails: string[]; rest: string } {
  const tail = finished ? "" : (/[^\s,;>]*$/.exec(text)?.[0] ?? "");
  const angled = /<([^<>]*)(?:>|$)/g;
  const emails: string[] = [];
  const words: string[] = [];
  for (const part of splitOutsideQuotes(text.slice(0, text.length - tail.length))) {
    // A quoted name can hold brackets or addresses of its own; only what is
    // outside the quotes says who the mail goes to.
    const unquoted = part.replace(/"[^"]*"?/g, " ");
    const named = Array.from(unquoted.matchAll(angled), (m) => unwrap(m[1])).filter((a) => LOOKS_LIKE_EMAIL.test(a));
    if (named.length > 0) {
      // The name is dropped. A complete address beside it still counts, and
      // one that isn't complete yet ("bob@y", "<jane@y>") stays in the field
      // to be finished, rather than vanishing with the name.
      const unfinished = (a: string) => a.length > 1 && a.includes("@");
      for (const m of Array.from(unquoted.matchAll(angled))) {
        const address = unwrap(m[1]);
        if (LOOKS_LIKE_EMAIL.test(address)) emails.push(address);
        else if (unfinished(address)) words.push(m[0].trim());
      }
      for (const word of unquoted.replace(angled, " ").split(/\s+/)) {
        const address = unwrap(word);
        if (LOOKS_LIKE_EMAIL.test(address)) emails.push(address);
        else if (unfinished(address)) words.push(word);
      }
      continue;
    }
    for (const word of part.split(/\s+/)) {
      if (!word) continue;
      const address = unwrap(word);
      if (LOOKS_LIKE_EMAIL.test(address)) emails.push(address);
      else words.push(word);
    }
  }
  if (emails.length === 0) return { emails, rest: keepAsTyped(text) };
  const kept = [...words, tail].filter(Boolean).join(" ");
  // Words left in front of an address that has just become a chip keep the
  // separator typed after it, so the next word can't run into them ("Sam"
  // and then "jane@y.com" must not make "Samjane@y.com").
  return { emails, rest: words.length > 0 && tail === "" ? `${kept} ` : kept };
}

/**
 * A To/Cc/Bcc field that behaves like a normal text input and, as the person
 * types, suggests addresses from their own sent and received mail
 * (GET /mail/recipient-suggestions). An account with no mail yet gets no
 * suggestions.
 *
 * Value is a flat list of committed email addresses, the chips; the text
 * being typed lives in local state. Only a complete address becomes a chip,
 * and typed text is never thrown away: a space, comma or semicolon after an
 * address (or the ">" closing "Name <address>") makes it a chip, while after
 * a name the text stays (a comma or semicolon after it is dropped), so
 * "Sam Stone" can be typed out and searched for. A paste is read whole,
 * "Name <address>" lists included, and every complete address in it becomes
 * a chip. Enter (when no suggestion is highlighted) and leaving the field do
 * the same for what was typed. Only the name in "Name <address>" is dropped;
 * whatever else isn't an address stays in the field,
 * and once the person leaves the field or presses Enter on it, it is pointed
 * out (aria-invalid and a hint under the field) to be finished or cleared.
 * The parent hears of that text through onDraftChange.
 *
 * Keyboard: ↓/↑ move through the suggestions, Enter or Tab takes the one
 * highlighted (Shift+Tab only moves back, and Enter with Ctrl, Alt or Cmd is
 * left to the page), Escape closes the list, Backspace in an empty field
 * removes the last address. What is highlighted is always what Enter adds:
 * when the person has typed a complete address that isn't one of the
 * suggestions, nothing is highlighted and Enter adds exactly what they typed.
 * The highlight follows a person, not a row: when a fresher answer arrives
 * and the list reorders, it stays on whoever the person had moved to. Only a
 * left click on a suggestion adds it.
 *
 * With `onPickGroup`, contact groups whose name matches are listed above the
 * people. Picking one adds nothing here: the parent is told its name and
 * decides who goes on the message. The highlight still starts on the best
 * person, unless no one matches or the group's whole name has been typed.
 */
export function RecipientInput({
  value,
  onChange,
  placeholder,
  autoFocus,
  exclude = [],
  label,
  onDraftChange,
  onPickGroup,
}: {
  value: string[];
  onChange: (emails: string[]) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Addresses already in the message's other fields — not suggested again. */
  exclude?: string[];
  /** Accessible name of the field, e.g. "To". */
  label?: string;
  /**
   * Hears the text in the field that isn't a chip yet, whenever it changes,
   * in the event that changes it ("" once it has become one, and when the
   * field goes away).
   */
  onDraftChange?: (text: string) => void;
  /** Offers contact groups too, and hears which one was picked. */
  onPickGroup?: (name: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  /** Enter was pressed on text that isn't an address: it's pointed out until the text changes. */
  const [flagged, setFlagged] = useState(false);
  /** Whether a long list of chips is shown whole. */
  const [unfolded, setUnfolded] = useState(false);
  /** The row (Option key) the person moved the highlight to (arrows or mouse), if any. */
  const [chosen, setChosen] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Where the caret goes once pasted text is in the field. */
  const caretRef = useRef<number | null>(null);
  const listId = useId();
  const hintId = `${listId}-hint`;
  const optionId = (i: number) => `${listId}-option-${i}`;

  // The parent hears of the text only when it changes, and in the same event
  // that changes it: a Send clicked straight out of the field then already
  // knows what was left in it, alongside any address the leaving made a chip.
  const reported = useRef("");
  const changeDraft = (next: string) => {
    setDraft(next);
    if (next === reported.current) return;
    reported.current = next;
    onDraftChange?.(next);
  };
  // A field that goes away takes its text with it. The latest callback is
  // kept for that, not the one the field was first given.
  const draftListener = useRef(onDraftChange);
  useEffect(() => {
    draftListener.current = onDraftChange;
  });
  useEffect(
    () => () => {
      if (reported.current !== "") draftListener.current?.("");
    },
    []
  );

  // Pasted text the field kept whole: the caret goes after it, where the
  // browser's own paste would have left it.
  useEffect(() => {
    if (caretRef.current === null) return;
    inputRef.current?.setSelectionRange(caretRef.current, caretRef.current);
    caretRef.current = null;
  }, [draft]);

  const term = draft.trim().toLowerCase();
  const debouncedTerm = useDebounced(term, DEBOUNCE_MS);
  const { data: suggestions = [], isPlaceholderData } = useRecipientSuggestions(debouncedTerm);

  // Don't suggest someone already on the message; the best eight of the rest.
  // The server's answer for what is typed now is shown as it is — it matched
  // on more than the one name it returns (every name the address sent mail
  // under, the caller's contact name, the directory). Only a list that is the
  // answer for an earlier, shorter prefix, shown while the next one loads, is
  // narrowed here to what is typed.
  const taken = useMemo(() => new Set([...value, ...exclude].map((e) => e.toLowerCase())), [value, exclude]);
  const current = !isPlaceholderData && debouncedTerm === term;
  const people = useMemo(
    () =>
      term
        ? suggestions.filter((s) => !taken.has(s.email.toLowerCase()) && (current || matches(s, term))).slice(0, MAX_SHOWN)
        : [],
    [suggestions, taken, term, current]
  );
  const { data: contactSummary } = useContactSummary(Boolean(onPickGroup));
  const allGroups = contactSummary?.groups;
  const options = useMemo<Option[]>(() => {
    const groups =
      onPickGroup && term
        ? (allGroups ?? [])
            .filter((g) => g.name.toLowerCase().includes(term))
            .sort((a, b) => Number(b.name.toLowerCase().startsWith(term)) - Number(a.name.toLowerCase().startsWith(term)))
            .slice(0, MAX_GROUPS)
        : [];
    return [
      // No address holds a colon, so a group's key is never a person's.
      ...groups.map((g) => ({ kind: "group" as const, key: `group:${g.name}`, name: g.name, count: g.count })),
      ...people.map((person) => ({ kind: "person" as const, key: person.email, person })),
    ];
  }, [allGroups, onPickGroup, people, term]);

  // A complete address typed out in full is taken as written unless it is
  // one of the suggestions; anything shorter starts on the best match. Once
  // the person moves, the highlight stays on that address while it is listed.
  const exactIndex = options.findIndex((o) => (o.kind === "group" ? o.name : o.person.email).toLowerCase() === term);
  const firstPerson = options.findIndex((o) => o.kind === "person");
  const defaultHighlight =
    options.length === 0 ? -1 : exactIndex >= 0 ? exactIndex : LOOKS_LIKE_EMAIL.test(term) ? -1 : Math.max(firstPerson, 0);
  const chosenIndex = chosen ? options.findIndex((o) => o.key === chosen) : -1;
  const highlight = chosenIndex >= 0 ? chosenIndex : defaultHighlight;
  // Typing something else starts again on the best match.
  useEffect(() => setChosen(null), [term]);

  const showList = open && term.length >= 1 && options.length > 0;

  // Text that isn't an address is pointed out once the person has moved on
  // from it (left the field, or pressed Enter on it), not while it's typed.
  const leftover = draft.trim();
  const invalid = leftover !== "" && (!focused || flagged);

  // Keep the highlighted suggestion in view while arrowing through a long list.
  useEffect(() => {
    if (!showList || highlight < 0) return;
    document.getElementById(optionId(highlight))?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, showList]);

  // Close the dropdown on outside click.
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open]);

  /** Adds the addresses not already on the field, each once; case doesn't make a new one. */
  const addEmails = (emails: string[]) => {
    const seen = new Set(value.map((v) => v.toLowerCase()));
    const fresh: string[] = [];
    for (const email of emails) {
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(email);
    }
    if (fresh.length === 0) return;
    // What the person adds here is shown, not folded away at once.
    setUnfolded(true);
    onChange([...value, ...fresh]);
  };

  const addSuggestion = (email: string) => {
    addEmails([email]);
    changeDraft("");
    setFlagged(false);
    setOpen(false);
    setChosen(null);
    inputRef.current?.focus();
  };

  const pick = (option: Option) => {
    if (option.kind === "person") {
      addSuggestion(option.person.email);
      return;
    }
    changeDraft("");
    setFlagged(false);
    setOpen(false);
    setChosen(null);
    onPickGroup?.(option.name);
  };

  const folded = value.length > FOLD_ABOVE && !unfolded;

  const removeAt = (i: number) => onChange(value.filter((_, idx) => idx !== i));

  /** Enter or leaving the field: every complete address becomes a chip, the rest stays. */
  const commitDraft = () => {
    const { emails, rest } = parseRecipients(draft, true);
    addEmails(emails);
    changeDraft(rest);
    return rest;
  };

  const handleChange = (text: string) => {
    const { emails, rest } = parseRecipients(text, false);
    addEmails(emails);
    changeDraft(rest);
    setFlagged(false);
    // Typing means the field has focus, whether or not its focus event was
    // seen (autoFocus can focus it before the handler is listening).
    setFocused(true);
    setOpen(true);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    // The field is one line; a list copied from elsewhere may be several.
    const pasted = e.clipboardData.getData("text").replace(/[\r\n\t]+/g, " ");
    if (!pasted) return;
    e.preventDefault();
    const input = e.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const text = input.value.slice(0, start) + pasted + input.value.slice(end);
    const { emails, rest } = parseRecipients(text, true);
    addEmails(emails);
    if (rest === text && rest !== draft) caretRef.current = start + pasted.length;
    changeDraft(rest);
    setFlagged(false);
    setOpen(true);
  };

  const move = (step: 1 | -1) => {
    if (options.length === 0) return;
    // A closed list (after Escape) reopens where it was, rather than one row on.
    if (!showList) {
      setOpen(true);
      if (highlight < 0) setChosen(options[0].key);
      return;
    }
    const next = highlight < 0 ? (step === 1 ? 0 : options.length - 1) : (highlight + step + options.length) % options.length;
    setChosen(options[next].key);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // A key that finishes an IME composition (Japanese, Chinese…) is not a
    // command. Safari ends the composition before the keydown of the Enter
    // that confirms it, so that keydown only gives itself away by keyCode 229.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    // Shift+Tab moves back a field, and Enter with Ctrl, Alt or Cmd may be a
    // shortcut elsewhere on the page; only the plain keys pick or add.
    const enter = e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey;
    const tab = e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
    if ((enter || tab) && showList && highlight >= 0 && options[highlight]) {
      e.preventDefault();
      pick(options[highlight]);
      return;
    }
    if (enter) {
      e.preventDefault();
      // Whatever isn't an address stays, pointed out, to be finished or cleared.
      setFlagged(commitDraft().trim() !== "");
      return;
    }
    if (e.key === "Backspace" && draft === "" && value.length > 0) {
      // Never takes off an address that is folded out of sight.
      if (folded) setUnfolded(true);
      else removeAt(value.length - 1);
      return;
    }
    if (e.key === "ArrowDown" && options.length > 0) {
      e.preventDefault();
      move(1);
      return;
    }
    if (e.key === "ArrowUp" && options.length > 0) {
      e.preventDefault();
      move(-1);
      return;
    }
    if (e.key === "Escape" && showList) {
      // Close the list, not whatever dialog the field sits in.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div>
      <div ref={containerRef} className="relative">
        <div
          className={`flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-lg border bg-[var(--surface)] px-2 py-1.5 focus-within:ring-1 ${
            invalid
              ? "border-[var(--crit)] focus-within:border-[var(--crit)] focus-within:ring-[var(--crit)]"
              : "border-[var(--border)] focus-within:border-[var(--accent)] focus-within:ring-[var(--accent)]"
          }`}
          onClick={() => inputRef.current?.focus()}
        >
          {(folded ? value.slice(0, FOLDED_TO) : value).map((email, i) => (
            <span
              key={`${email}-${i}`}
              className="zoiko-pill accent flex max-w-full items-center gap-1 !py-0.5"
              data-testid="recipient-chip"
            >
              <span className="max-w-[220px] truncate">{email}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeAt(i);
                }}
                className="rounded-full p-0.5 hover:bg-black/10"
                aria-label={`Remove ${email}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {value.length > FOLD_ABOVE && (
            <button
              type="button"
              data-testid="recipient-fold"
              onClick={(e) => {
                e.stopPropagation();
                setUnfolded(folded);
              }}
              className="rounded-md px-1.5 py-0.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--s2)]"
            >
              {folded ? `+${value.length - FOLDED_TO} more` : "Show less"}
            </button>
          )}
          <input
            ref={inputRef}
            type="text"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoFocus={autoFocus}
            role="combobox"
            aria-label={label}
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listId}
            aria-activedescendant={showList && highlight >= 0 ? optionId(highlight) : undefined}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={invalid ? hintId : undefined}
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              setFocused(true);
              setOpen(true);
            }}
            onBlur={() => {
              setFocused(false);
              setOpen(false);
              commitDraft();
            }}
            placeholder={value.length === 0 ? placeholder : ""}
            className={`min-w-[120px] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-[var(--ink3)] ${
              invalid ? "text-[var(--crit)]" : "text-[var(--ink)]"
            }`}
          />
        </div>

        {showList && (
          <div
            className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-[var(--sh2)]"
            // Clicking the list (its scrollbar included) must not take focus
            // from the field: leaving the field closes the list and settles
            // the half-typed text.
            onMouseDown={(e) => e.preventDefault()}
          >
            <ul
              id={listId}
              role="listbox"
              aria-label={label ? `${label} suggestions` : "Suggestions"}
              data-testid="recipient-suggestions"
              className="max-h-64 overflow-y-auto py-1"
            >
              {options.map((option, i) => {
                const active = i === highlight;
                if (option.kind === "group") {
                  return (
                    <li
                      key={option.key}
                      id={optionId(i)}
                      role="option"
                      aria-selected={active}
                      data-testid="group-suggestion"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (e.button === 0 && !e.ctrlKey) pick(option);
                      }}
                      onMouseMove={() => {
                        if (!active) setChosen(option.key);
                      }}
                      className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 ${active ? "bg-[var(--s2)]" : ""}`}
                    >
                      <span
                        aria-hidden
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-[var(--accent)]"
                      >
                        <Users className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-[var(--ink2)]">
                          <Highlighted text={option.name} term={term} />
                        </span>
                        <span className="block truncate text-xs text-[var(--ink3)]">
                          Contact group · {option.count} {option.count === 1 ? "contact" : "contacts"}
                        </span>
                      </span>
                    </li>
                  );
                }
                const s = option.person;
                return (
                  <li
                    key={s.email}
                    id={optionId(i)}
                    role="option"
                    aria-selected={active}
                    data-testid="recipient-suggestion"
                    data-email={s.email}
                    // onMouseDown (not onClick), with preventDefault, so the
                    // field never loses focus. Only the main button adds: a
                    // right-click to copy the address shouldn't put them on,
                    // and neither should Ctrl+click, the right-click on a Mac.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      if (e.button === 0 && !e.ctrlKey) addSuggestion(s.email);
                    }}
                    onMouseMove={() => {
                      if (!active) setChosen(s.email);
                    }}
                    className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 ${active ? "bg-[var(--s2)]" : ""}`}
                  >
                    <span
                      aria-hidden
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-[11px] font-bold text-[var(--accent)]"
                    >
                      {initialsFor(s.name, s.email)}
                    </span>
                    <span className="min-w-0 flex-1">
                      {s.name ? (
                        <Fragment>
                          <span className="block truncate text-sm text-[var(--ink2)]">
                            <Highlighted text={s.name} term={term} />
                          </span>
                          <span className="block truncate text-xs text-[var(--ink3)]">
                            <Highlighted text={s.email} term={term} />
                          </span>
                        </Fragment>
                      ) : (
                        <span className="block truncate text-sm text-[var(--ink2)]">
                          <Highlighted text={s.email} term={term} />
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="hidden items-center justify-between gap-3 border-t border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--ink3)] sm:flex">
              <span>{options.some((o) => o.kind === "group") ? "From your contacts and mail" : "From your mail"}</span>
              <span>
                <kbd className="font-sans">↑</kbd> <kbd className="font-sans">↓</kbd> to move ·{" "}
                <kbd className="font-sans">Enter</kbd> to add · <kbd className="font-sans">Esc</kbd> to close
              </span>
            </div>
          </div>
        )}
      </div>

      {/* A live region, mounted before the hint arrives, so a screen reader
          announces it: after Enter, focus stays in the field, where a change
          to aria-invalid or aria-describedby alone goes unread. */}
      <div aria-live="polite">
        {invalid && (
          <p id={hintId} data-testid="recipient-invalid" className="mt-1 text-[11.5px] text-[var(--crit)]">
            {`"${leftover}" isn't a complete email address.`}
          </p>
        )}
      </div>
    </div>
  );
}

export default RecipientInput;

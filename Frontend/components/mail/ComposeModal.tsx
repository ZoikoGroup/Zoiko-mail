"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X, Save, AlertCircle, CheckCircle2, Paperclip, ChevronDown, ChevronRight } from "lucide-react";
import { useComposerSubmit, type ComposerMode, useSignature, useSendableMailboxes } from "@/lib/mail-hooks";
import { useMe } from "@/lib/auth-hooks";
import { ApiError, newIdempotencyKey } from "@/lib/api-client";
import {
  ATTACHMENT_ACCEPT,
  attachmentProblem,
  isFileRefusal,
  isRetryable,
  isStorageFull,
  withRetry,
  zipSignatureProblem,
} from "@/lib/attachment-rules";
import {
  deleteAttachment,
  getMessage,
  scheduleDraft,
  sendDraft,
  updateDraft,
  uploadAttachment,
} from "@/lib/mail-api";
import type { MailAttachment, MailItem } from "@/lib/mail-api";
import { forwardSubject, quotedOriginal, replyRecipients, replySubject } from "@/lib/mail-reply";
import { formatBytes } from "@/lib/file-kind";
import type { StartingEmail } from "@/lib/answer-email";
import { RecipientInput } from "@/components/mail/RecipientInput";
import { RichTextEditor } from "@/components/mail/RichTextEditor";
import { SendMenu } from "@/components/mail/SendMenu";
import { Modal } from "@/components/ui/Modal";
import { AletCheck } from "@/components/mail/AletCheck";
import { Sketch } from "@/components/mail/Sketch";
import {
  AttachmentTile,
  FilePreview,
  attachmentPreviewItem,
  localFilePreviewItem,
  type PreviewItem,
} from "@/components/mail/AttachmentPreview";

// What the file picker offers and what is checked before an upload: the same
// list the server enforces (lib/attachment-rules.ts).
const ACCEPT = ATTACHMENT_ACCEPT;

const MODE_TITLE: Record<ComposerMode, string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
  edit: "Edit draft",
};

/** How long to wait after the last keystroke before autosaving. Long enough
 * that we aren't firing a request per character, short enough that closing
 * the tab mid-sentence rarely loses more than this much typing. */
const AUTOSAVE_DEBOUNCE_MS = 2000;

/**
 * What the composer says about files that didn't reach the draft as the
 * person meant: refused for what they are (the server's own reasons), held
 * back by a full mailbox, or taken off while uploading and still on the draft.
 */
function fileTrouble(refusals: string[], noRoom: string[], stuck: string[]): string {
  const said: string[] = [];
  if (refusals.length > 0) {
    said.push(`${refusals.join(" ")} ${refusals.length === 1 ? "It has" : "They have"} been removed from this message.`);
  }
  if (noRoom.length > 0) {
    const one = noRoom.length === 1;
    said.push(
      `Your mailbox is full, so ${noRoom.join(", ")} couldn't be attached. ${one ? "It stays" : "They stay"} on this message — free up space (empty Trash, or delete mail with large attachments) and send again, or remove ${one ? "it" : "them"}.`
    );
  }
  if (stuck.length > 0) {
    const one = stuck.length === 1;
    said.push(
      `${stuck.join(", ")} ${one ? "was" : "were"} still uploading when you removed ${one ? "it" : "them"}, and couldn't be taken off the draft. Remove ${one ? "it" : "them"} again.`
    );
  }
  return said.join(" ");
}

export function ComposeModal({
  open,
  mode,
  source,
  onClose,
  defaultSendAsMailboxId,
  initialTo,
  startWith,
  onDone,
}: {
  open: boolean;
  mode: ComposerMode;
  source: MailItem | null;
  onClose: () => void;
  /** Recipients a new message starts with (Email from Contacts). */
  initialTo?: string[];
  /**
   * An email a new message starts with (Compose Email under one of Alet's
   * answers), above the signature. It opens over another page, so closing it
   * or pressing Back first asks about changes that are not in Drafts.
   */
  startWith?: StartingEmail | null;
  /** The message was sent, scheduled or saved, and the composer is closing. */
  onDone?: (action: "send" | "draft" | "schedule") => void;
  /** Reply from a shared inbox as that inbox, rather than as oneself. */
  defaultSendAsMailboxId?: string | null;
}) {
  const submit = useComposerSubmit();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The composer's own window, which Alet and Sketch open inside.
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
  // The From options. A workspace with no shared mailboxes gets exactly one
  // entry, and the picker stays hidden — nobody should have to choose between
  // one thing.
  const { data: sendable, isFetched: sendableFetched } = useSendableMailboxes();
  const { data: me } = useMe();
  const options = sendable?.mailboxes ?? [];
  const ownAddress = options.find((mailbox) => !mailbox.shared)?.address;

  const [sendAsMailboxId, setSendAsMailboxId] = useState("");
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  // What is typed in each recipient field but isn't an address yet. The field
  // keeps it, marked, so Send can stop instead of quietly leaving someone out.
  const leftoverRef = useRef({ to: "", cc: "", bcc: "" });
  const keepLeftover = useMemo(
    () => ({
      to: (text: string) => {
        leftoverRef.current.to = text;
      },
      cc: (text: string) => {
        leftoverRef.current.cc = text;
      },
      bcc: (text: string) => {
        leftoverRef.current.bcc = text;
      },
    }),
    []
  );
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [showQuote, setShowQuote] = useState(false);
  // Files picked but not yet on the draft, and attachments the draft has.
  const [files, setFiles] = useState<File[]>([]);
  const [attached, setAttached] = useState<MailAttachment[]>([]);
  // Picked files the mailbox had no room for, marked on their tiles until they
  // go up or are taken off. (noRoomRef below holds the same files for syncs.)
  const [noRoomFiles, setNoRoomFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  // Which attachment the viewer is showing, if it is open.
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "gate" | "ok" | "err"; text: string } | null>(null);
  // The text of addFiles' own last notice: a clean pick takes that down, and
  // never a notice something else put up.
  const pickNoticeRef = useRef<string | null>(null);
  const { data: sigData } = useSignature();

  // Autosave. draftId is null until the first save actually creates a
  // draft row — before that there's nothing to PATCH, so the first save
  // goes through the mode-specific creation (createDraft / reply / replyAll /
  // forward); every save after that is a plain updateDraft against that id.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saving, setSaving] = useState(false);
  const draftIdRef = useRef<string | null>(null);
  draftIdRef.current = draftId;
  // The one in-flight creation, shared by autosave and Send so the two can
  // never create a draft each.
  const creatingRef = useRef<Promise<string> | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const filesRef = useRef<File[]>([]);
  filesRef.current = files;
  const uploadedRef = useRef(new WeakSet<File>());
  /** Files the mailbox had no room for: autosave leaves them; Send tries again. */
  const noRoomRef = useRef(new WeakSet<File>());
  // Files refused for what they are, and files the person took off. filesRef
  // lags a render behind, so a sync can't rely on it alone to leave them out.
  const refusedRef = useRef(new WeakSet<File>());
  const removedRef = useRef(new WeakSet<File>());
  // What syncs have said that no Send, Schedule or Save draft has stopped for
  // yet. An autosave's notice is easily missed, or replaced, before Send.
  const unreportedRef = useRef<{ refusals: string[]; stuck: MailAttachment[] }>({ refusals: [], stuck: [] });
  const syncingRef = useRef<Promise<void>>(Promise.resolve());
  // Counts the composer's openings. It stays mounted while closed, so work
  // started for one message checks this before it touches the next.
  const sessionRef = useRef(0);
  // One Idempotency-Key per file, kept for every retry of that file, so an
  // upload whose answer was lost is not stored twice (a different file gets
  // a different key — reusing one would replay the first file's answer).
  const fileKeysRef = useRef(new WeakMap<File, string>());
  // One key per draft and action, kept until the action is known to have
  // happened, so a retried send can never send twice.
  const actionKeysRef = useRef(new Map<string, string>());
  // A send whose outcome is unknown (the connection dropped, or the server
  // failed): the next Send retries just the send, with the same key.
  const sendUnconfirmedRef = useRef(false);
  const keyFor = (file: File) => {
    let key = fileKeysRef.current.get(file);
    if (!key) {
      key = newIdempotencyKey();
      fileKeysRef.current.set(file, key);
    }
    return key;
  };
  // A schedule's key includes its time: rescheduling is a different request.
  const actionKey = (draft: string, action: "send" | "schedule", variant = "") => {
    const name = `${action}:${draft}:${variant}`;
    let key = actionKeysRef.current.get(name);
    if (!key) {
      key = newIdempotencyKey();
      actionKeysRef.current.set(name, key);
    }
    return key;
  };
  // What the body was when the composer opened (the signature), so a reply
  // isn't autosaved before anything has been written.
  const initialTextRef = useRef("");
  const prefilledRef = useRef<string | null>(null);

  const isReply = mode === "reply" || mode === "replyAll";
  const srcMsg = source?.message;
  // The original, carried below what is typed. A draft being edited already
  // has it in its body.
  const quote = useMemo(
    () => (srcMsg && (isReply || mode === "forward") ? quotedOriginal(srcMsg, isReply ? "reply" : "forward") : null),
    [srcMsg, isReply, mode]
  );
  const fullText = bodyText + (quote?.textSuffix ?? "");
  const fullHtml = bodyHtml + (quote?.htmlSuffix ?? "");

  // What would be lost if the composer closed now: anything that differs from
  // the email it started with and from the last save.
  const guarded = open && Boolean(startWith);
  const content = JSON.stringify([subject, to, cc, bcc, fullHtml]);
  const keptRef = useRef("");
  const unsaved = guarded && (content !== keptRef.current || files.length > 0);
  const [askingToClose, setAskingToClose] = useState(false);

  // Reset the form whenever the composer opens for a new context.
  useEffect(() => {
    if (!open) {
      prefilledRef.current = null;
      return;
    }
    // A new session. Work the last one still has in flight sees this and
    // stops before it touches the new one, and nothing here waits for it, so
    // what that work would have reset when it finished is reset here.
    sessionRef.current += 1;
    syncingRef.current = Promise.resolve();
    setBusy(false);
    setSaving(false);
    setUploading(false);
    setShowBcc(false);
    setFiles([]);
    setAttached([]);
    setNoRoomFiles([]);
    setNotice(null);
    setSavedAt(null);
    setShowQuote(false);
    setPreviewIndex(null);
    creatingRef.current = null;
    uploadedRef.current = new WeakSet();
    noRoomRef.current = new WeakSet();
    refusedRef.current = new WeakSet();
    removedRef.current = new WeakSet();
    unreportedRef.current = { refusals: [], stuck: [] };
    pickNoticeRef.current = null;
    leftoverRef.current = { to: "", cc: "", bcc: "" };
    setAskingToClose(false);
    fileKeysRef.current = new WeakMap();
    actionKeysRef.current = new Map();
    sendUnconfirmedRef.current = false;
    // Defaults to one's own address every time the composer opens, rather than
    // remembering the last shared mailbox used: sending as the team by
    // accident is the mistake worth designing against.
    // A reply to a shared inbox's message goes out as that inbox — the
    // message was read from it, and the server reads the source there.
    setSendAsMailboxId(defaultSendAsMailboxId ?? "");

    if (mode === "edit" && source?.message) {
      // Reopening an existing draft: load what was already saved instead of
      // starting blank, and point every save/send at that same draft id so
      // we PATCH it instead of creating a second draft.
      const msg = source.message;
      setTo(msg.recipients.filter((r) => r.type === "TO").map((r) => r.email));
      setCc(msg.recipients.filter((r) => r.type === "CC").map((r) => r.email));
      const savedBcc = msg.recipients.filter((r) => r.type === "BCC").map((r) => r.email);
      setBcc(savedBcc);
      setShowBcc(savedBcc.length > 0);
      setSubject(msg.subject ?? "");
      setBodyHtml(msg.htmlBody ?? "");
      setBodyText(msg.textBody ?? "");
      initialTextRef.current = msg.textBody ?? "";
      setAttached(msg.attachments ?? []);
      setDraftId(source.messageId);
      return;
    }

    setTo(mode === "new" ? initialTo ?? [] : []);
    setCc([]);
    setBcc([]);
    const sig = sigData?.signature;
    const start = mode === "new" ? startWith : null;
    const initial = (start?.html ?? "") + (sig ? `<p></p><p>--</p><p>${sig.replace(/\n/g, "<br/>")}</p>` : "");
    const initialText = (start?.text ?? "") + (sig ? `\n\n--\n${sig}` : "");
    setBodyHtml(initial);
    setBodyText(initialText);
    initialTextRef.current = initialText;
    setDraftId(null);
    keptRef.current = JSON.stringify([start?.subject ?? "", initialTo ?? [], [], [], initial]);
    if (mode === "new") setSubject(start?.subject ?? "");
    else if (mode === "forward") setSubject(forwardSubject(source?.message?.subject));
    else setSubject(replySubject(source?.message?.subject));
  }, [open, mode, source?.messageId]);

  // Fill a reply's To and Cc the way the server addresses it, once we know
  // which addresses are ours. They stay editable, as in any mail client.
  useEffect(() => {
    if (!open || !isReply || !srcMsg || !source) return;
    const key = `${mode}:${source.messageId}`;
    if (prefilledRef.current === key || !sendableFetched) return;
    prefilledRef.current = key;
    const own = [me?.email, ...(sendable?.mailboxes ?? []).map((mailbox) => mailbox.address)];
    const prefilled = replyRecipients(srcMsg, own, mode === "replyAll");
    setTo(prefilled.to);
    setCc(prefilled.cc);
  }, [open, isReply, mode, source, srcMsg, sendableFetched, sendable, me?.email]);

  /** The draft's id, creating the draft first if there isn't one yet. */
  const ensureDraft = async (): Promise<string> => {
    if (draftIdRef.current) return draftIdRef.current;
    if (!creatingRef.current) {
      const session = sessionRef.current;
      creatingRef.current = submit
        .mutateAsync({
          mode,
          sourceId: source?.messageId,
          subject: mode === "new" || mode === "edit" ? subject : undefined,
          recipients: mode === "new" || mode === "forward" ? { to, cc, bcc } : undefined,
          textBody: fullText,
          htmlBody: fullHtml,
          action: "draft",
          sendAsMailboxId: sendAsMailboxId || undefined,
          includesQuote: quote ? true : undefined,
        })
        .then((result) => {
          // Not if the composer has been opened again for another message
          // meanwhile: that one would then save over this draft.
          if (sessionRef.current === session) {
            draftIdRef.current = result.draftId;
            setDraftId(result.draftId);
          }
          return result.draftId;
        })
        .catch((err) => {
          if (sessionRef.current === session) creatingRef.current = null;
          throw err;
        });
    }
    return creatingRef.current;
  };

  /** A file the mailbox had no room for that has since gone up, been refused or been taken off. */
  const forgetNoRoom = (file: File) => {
    noRoomRef.current.delete(file);
    setNoRoomFiles((prev) => (prev.includes(file) ? prev.filter((f) => f !== file) : prev));
  };

  /**
   * Puts every picked file on the draft. Each file is uploaded once.
   *
   * A file the server refuses for what it is — a ZIP holding a program, a
   * renamed executable, an archive that would unpack to gigabytes — is taken
   * off the message and the reason shown the moment it is refused, even
   * during a silent autosave: left in place it would fail every Send without
   * saying why. The other files still upload. The refusal is also kept until
   * a Send, Schedule or Save draft (`explicit`) has stopped once to say it:
   * otherwise a Send pressed while an autosave is still uploading would go
   * out without the file, and the notice would close with the composer.
   *
   * A file the mailbox has no room for is not the file's fault, so it stays
   * on the message, marked, with the reason shown. Autosave does not upload
   * it again on every pause in typing; Send and Save draft do, and stop
   * while there is still no room.
   *
   * A file taken off while the sync is under way is not uploaded. One taken
   * off while it was uploading is deleted from the draft again — or, if
   * that fails, shown on the draft so it can be removed rather than sent
   * unseen, and kept for the next Send to stop at like a refusal.
   *
   * Any other failure stops the sync. What was already said is still said,
   * in front of that failure's own message.
   *
   * A sync belongs to the session that started it. Once the composer has
   * been opened again for another message, it stops quietly before its next
   * upload and changes nothing in the new session.
   */
  const syncAttachments = (id: string, explicit: boolean): Promise<void> => {
    const session = sessionRef.current;
    const current = () => sessionRef.current === session;
    const next = syncingRef.current.catch(() => undefined).then(async () => {
      if (!current()) return;
      const pending = filesRef.current.filter(
        (file) =>
          !uploadedRef.current.has(file) &&
          !refusedRef.current.has(file) &&
          !removedRef.current.has(file) &&
          (explicit || !noRoomRef.current.has(file))
      );
      // The files themselves, not their names: one the person takes off after
      // the mailbox turned it away is no longer mentioned, nor stopped for.
      const noRoom: File[] = [];
      let failure: unknown = null;
      const trouble = () =>
        fileTrouble(
          unreportedRef.current.refusals,
          noRoom.filter((file) => !removedRef.current.has(file)).map((file) => file.name),
          unreportedRef.current.stuck.map((attachment) => attachment.fileName)
        );
      // Said the moment it happens, with everything said so far — even from
      // a silent autosave, which swallows what it throws. Remembered, so an
      // autosave can stop short of "Draft saved".
      const said = { anything: false };
      const say = () => {
        said.anything = true;
        setNotice({ kind: "err", text: trouble() });
      };
      if (pending.length > 0) {
        setUploading(true);
        try {
          for (const file of pending) {
            if (!current()) return;
            if (removedRef.current.has(file)) continue;
            const key = keyFor(file);
            try {
              const attachment = await withRetry(() => uploadAttachment(id, file, key));
              if (!current()) return;
              if (removedRef.current.has(file)) {
                // Taken off while it was on its way up: off the draft too.
                const gone = await deleteAttachment(id, attachment.id).then(
                  () => true,
                  () => false
                );
                if (!current()) return;
                if (!gone) {
                  setAttached((prev) => [...prev, attachment]);
                  unreportedRef.current.stuck.push(attachment);
                  say();
                }
                continue;
              }
              uploadedRef.current.add(file);
              forgetNoRoom(file);
              setFiles((prev) => prev.filter((f) => f !== file));
              setAttached((prev) => [...prev, attachment]);
            } catch (err) {
              if (!current()) return;
              // A file taken off meanwhile that was refused, or had no room,
              // isn't on the draft and needs no word. Any other failure still
              // stops the sync: the file may have been stored all the same.
              const removed = removedRef.current.has(file);
              if (isFileRefusal(err)) {
                refusedRef.current.add(file);
                if (removed) continue;
                forgetNoRoom(file);
                setFiles((prev) => prev.filter((f) => f !== file));
                unreportedRef.current.refusals.push(err.message);
                say();
              } else if (isStorageFull(err)) {
                if (removed) continue;
                noRoomRef.current.add(file);
                setNoRoomFiles((prev) => (prev.includes(file) ? prev : [...prev, file]));
                noRoom.push(file);
                say();
              } else {
                failure = err;
                break;
              }
            }
          }
        } finally {
          if (current()) setUploading(false);
        }
      }
      if (explicit) {
        // Said once, to the Send, Schedule or Save draft that asked; then forgotten.
        const text = trouble();
        unreportedRef.current = { refusals: [], stuck: [] };
        if (failure !== null) {
          if (!text) throw failure;
          const reason = failure instanceof Error ? failure.message : "Something went wrong. Try again.";
          throw new Error(`${text} ${reason}`);
        }
        if (text) throw new Error(text);
        return;
      }
      // An autosave keeps what it found for the next Send. It throws only so
      // it doesn't say "Draft saved"; nobody sees what it throws.
      if (failure !== null) throw failure;
      if (said.anything) throw new Error(trouble());
    });
    syncingRef.current = next;
    return next;
  };

  const saveBody = (id: string) =>
    updateDraft(id, {
      subject,
      // A draft must keep at least one To; while it has none, the saved
      // recipients are left as they are.
      recipients: to.length > 0 ? { to, cc, bcc } : undefined,
      textBody: fullText,
      htmlBody: fullHtml,
    });

  // Debounced autosave. Skipped until there's something worth saving, and
  // skipped entirely while a send/schedule is in flight so autosave can't
  // race the real send.
  useEffect(() => {
    if (!open || busy) return;
    const typed = bodyText.trim() !== initialTextRef.current.trim();
    const hasContent = isReply
      ? typed || files.length > 0
      : typed || subject.trim().length > 0 || to.length > 0 || files.length > 0;
    if (!hasContent) return;
    // The server keeps no draft without a recipient, so there is nothing to try yet.
    if (startWith && !draftIdRef.current && to.length === 0) return;

    // The session this save belongs to: if the composer is opened again for
    // another message meanwhile, the save stops and leaves that one alone.
    const session = sessionRef.current;
    const current = () => sessionRef.current === session;
    const t = setTimeout(async () => {
      if (busyRef.current || !current()) return;
      setSaving(true);
      try {
        // One being created right now was started with earlier content.
        const existing = draftIdRef.current ?? creatingRef.current;
        const id = await ensureDraft();
        if (!current()) return;
        // A draft created just now already holds this content (apart from
        // edited reply recipients, which the update below carries).
        if (existing || isReply) await saveBody(id);
        if (!current()) return;
        await syncAttachments(id, false);
        if (!current()) return;
        // Not while a file the mailbox had no room for is waiting: the draft
        // doesn't have it, so it isn't saved as it stands.
        if (!filesRef.current.some((file) => noRoomRef.current.has(file))) setSavedAt(new Date());
        // A draft keeps its last recipient, so one without any is not saved as it stands.
        if (to.length > 0) keptRef.current = content;
      } catch {
        // Autosave failures stay silent — they shouldn't interrupt typing.
        // (A file refused, or held back by a full mailbox, is still said at
        // once by syncAttachments.) The explicit Send / Save draft buttons
        // surface errors via the `notice` banner below.
      } finally {
        if (current()) setSaving(false);
      }
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyText, bodyHtml, subject, to, cc, bcc, files, open]);

  // Opened over another page, the composer has its own step in the browser's
  // history: Back closes it, as it does a page, and leaves the page under it.
  const steppedRef = useRef(false);
  const step = useCallback(() => {
    window.history.pushState(null, "", window.location.href);
    steppedRef.current = true;
  }, []);
  /** Closes the composer, and takes its step out of the history again. */
  const finish = () => {
    if (steppedRef.current) {
      steppedRef.current = false;
      window.history.back();
    }
    onClose();
  };
  const requestClose = () => {
    if (busy) return;
    if (unsaved) setAskingToClose(true);
    else finish();
  };
  const onBackRef = useRef(() => {});
  onBackRef.current = () => {
    steppedRef.current = false;
    if (busy || unsaved) step();
    requestClose();
  };
  useEffect(() => {
    if (!guarded) return;
    step();
    const onBack = () => onBackRef.current();
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [guarded, step]);
  // A reload or a closed tab: the browser asks.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  const keepEditing = useCallback(() => setAskingToClose(false), []);

  if (!open) return null;

  const addFiles = async (incoming: FileList | null) => {
    if (!incoming) return;
    const session = sessionRef.current;
    const arr = Array.from(incoming);
    // Deduplicate by name+size, against both pending and attached files.
    const existing = new Set([
      ...files.map((f) => `${f.name}:${f.size}`),
      ...attached.map((a) => `${a.fileName}:${a.sizeBytes}`),
    ]);
    const fresh = arr.filter((f) => !existing.has(`${f.name}:${f.size}`));
    // Refused here, with the reason, rather than after an upload fails. A
    // .zip is also checked to really be one; the server then checks inside it.
    const verdicts = await Promise.all(
      fresh.map(async (file) => attachmentProblem(file) ?? (await zipSignatureProblem(file).catch(() => null)))
    );
    // Picked in a composer that has since been opened again for another message.
    if (sessionRef.current !== session) return;
    const problems = verdicts.filter((problem): problem is string => problem !== null);
    const accepted = fresh.filter((_, i) => verdicts[i] === null);
    if (problems.length > 0) {
      const text = problems.join(" ");
      pickNoticeRef.current = text;
      setNotice({ kind: "err", text });
    } else {
      // A clean pick takes down what the last pick said, and only that: a
      // refusal or a full mailbox still stands until it is dealt with.
      const own = pickNoticeRef.current;
      pickNoticeRef.current = null;
      if (own !== null) setNotice((prev) => (prev?.text === own ? null : prev));
    }
    // Against the list as it is now: a second pick may have landed meanwhile.
    setFiles((prev) => [...prev, ...accepted.filter((f) => !prev.some((p) => p.name === f.name && p.size === f.size))]);
  };

  const removeFile = (file: File) => {
    // Remembered for a sync already under way: it skips the file, or takes
    // it off the draft again if it is uploading right now.
    removedRef.current.add(file);
    forgetNoRoom(file);
    setFiles((prev) => prev.filter((f) => f !== file));
  };

  const removeAttached = async (attachment: MailAttachment) => {
    if (!draftId) return;
    const session = sessionRef.current;
    try {
      await deleteAttachment(draftId, attachment.id);
      if (sessionRef.current !== session) return;
      setAttached((prev) => prev.filter((a) => a.id !== attachment.id));
      // Off the draft now, so a Send has nothing left to say about it.
      unreportedRef.current.stuck = unreportedRef.current.stuck.filter((a) => a.id !== attachment.id);
    } catch (err) {
      if (sessionRef.current !== session) return;
      setNotice({ kind: "err", text: err instanceof Error ? err.message : "Couldn't remove the attachment." });
    }
  };

  // Everything attached, in the order listed: on the draft already, then
  // waiting to upload. Previewed from the server or the browser respectively.
  const previewItems: PreviewItem[] = [
    ...attached.map((a) => attachmentPreviewItem(draftId ?? "", a)),
    ...files.map((f) => localFilePreviewItem(f, keyFor(f))),
  ];

  const totalSize = files.reduce((sum, f) => sum + f.size, 0) + attached.reduce((sum, a) => sum + a.sizeBytes, 0);
  const attachmentCount = files.length + attached.length;

  const run = async (action: "send" | "draft" | "schedule", scheduledAt?: Date) => {
    setNotice(null);

    // Text left in a recipient field that never became an address. Sending
    // without it would quietly leave out someone the person meant to write
    // to; a draft may keep it unfinished.
    if (action !== "draft") {
      const leftovers = { To: leftoverRef.current.to, Cc: leftoverRef.current.cc, Bcc: leftoverRef.current.bcc };
      for (const [label, text] of Object.entries(leftovers)) {
        if (text.trim()) {
          setNotice({ kind: "err", text: `"${text.trim()}" in ${label} isn't a complete email address. Finish it or clear it.` });
          return;
        }
      }
    }
    if (to.length === 0) {
      setNotice({ kind: "err", text: "Add at least one recipient." });
      return;
    }
    if (action === "schedule" && !scheduledAt) {
      setNotice({ kind: "err", text: "Pick a date and time to schedule." });
      return;
    }

    // One path for every mode: make sure the draft exists (reusing the one
    // autosave made), write the current content to it, put the attachments
    // on it, then act on it. Creating-and-sending in one go would skip the
    // attachments and any edits to a reply's recipients.
    // If the composer is opened again for another message meanwhile, this
    // stops at its next step. It never sends a message whose files stopped
    // uploading, and it puts no notice on, holds up or closes the new one.
    const session = sessionRef.current;
    const current = () => sessionRef.current === session;
    setBusy(true);
    try {
      const id = await ensureDraft();
      if (!current()) return;
      // After a send whose outcome is unknown, the draft may already be
      // gone; saving it again would fail. Retry just the send, same key.
      const resumingSend = action === "send" && sendUnconfirmedRef.current;
      if (!resumingSend) {
        await saveBody(id);
        if (!current()) return;
        await syncAttachments(id, true);
        if (!current()) return;
      }
      if (action === "send") {
        try {
          await withRetry(() => sendDraft(id, actionKey(id, "send")));
          if (current()) sendUnconfirmedRef.current = false;
        } catch (err) {
          if (!current()) return;
          if (isRetryable(err)) {
            // It may have gone. Say so, and make the next Send safe.
            sendUnconfirmedRef.current = true;
            setNotice({
              kind: "err",
              text: "We couldn't confirm the message was sent — the connection to Zoiko Mail dropped. Press Send again: it will not be sent twice.",
            });
            return;
          }
          // A blocked send keeps the message as a draft rather than losing it.
          if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
            setNotice({
              kind: "gate",
              text:
                err.status === 429
                  ? "Your mailbox can't send right now (suspended or warming up). Saved as a draft."
                  : err.message || "Sending isn't enabled for your mailbox yet. Saved as a draft.",
            });
            return; // keep the composer open so they can see what happened
          }
          throw err;
        }
      } else if (action === "schedule" && scheduledAt) {
        await withRetry(() => scheduleDraft(id, scheduledAt.toISOString(), actionKey(id, "schedule", scheduledAt.toISOString())));
      }
      // Sent or scheduled: the lists change, whichever message the composer holds now.
      void qc.invalidateQueries({ queryKey: ["mail"] });
      if (current()) {
        onDone?.(action);
        finish();
      }
    } catch (err) {
      if (!current()) return;
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Something went wrong. Try again.",
      });
      // The draft may have been created before the failure; reload its
      // attachment list so what is shown is what it has.
      const id = draftIdRef.current;
      if (id) {
        getMessage(id)
          .then((item) => {
            if (current()) setAttached(item.message.attachments ?? []);
          })
          .catch(() => undefined);
      }
    } finally {
      if (current()) setBusy(false);
    }
  };

  const field =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      {/* Not closable while a Send, Schedule or Save draft is under way:
          opening the composer again for another message would leave that
          action stopped half-way, with the message still in Drafts. */}
      <div className="absolute inset-0 bg-black/50" onClick={requestClose} />
      <div
        ref={setDialog}
        role="dialog"
        aria-label={MODE_TITLE[mode]}
        className="relative flex max-h-[92vh] w-full max-w-2xl flex-col rounded-t-2xl bg-[var(--surface)] shadow-[var(--sh3)] sm:rounded-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3">
          <h2 className="font-editorial text-lg text-[var(--ink)]">{MODE_TITLE[mode]}</h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-[var(--ink3)]">
              {saving ? "Saving…" : savedAt ? `Draft saved ${savedAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : ""}
            </span>
            <button
              onClick={requestClose}
              disabled={busy}
              aria-label="Close"
              title={busy ? "Wait until this finishes" : undefined}
              className="rounded-md p-1.5 text-[var(--ink3)] hover:bg-[var(--s2)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {options.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-[var(--ink3)]">
              <span className="w-9 shrink-0">From</span>
              <select
                className={field}
                value={sendAsMailboxId}
                onChange={(e) => setSendAsMailboxId(e.target.value)}
                // The From of a draft is fixed when it is created.
                disabled={Boolean(draftId)}
              >
                <option value="">{ownAddress ?? "My address"}</option>
                {options
                  .filter((mailbox) => mailbox.shared)
                  .map((mailbox) => (
                    <option key={mailbox.id} value={mailbox.id} disabled={mailbox.sendSuspended}>
                      {mailbox.address}
                      {mailbox.sendSuspended ? " — sending suspended" : ""}
                    </option>
                  ))}
              </select>
            </label>
          )}

          {sendAsMailboxId && (
            // Sending in a team's name is worth stating plainly. The audit
            // trail records both the mailbox and the person either way.
            <p className="text-xs text-[var(--ink3)]">
              This goes out from the shared address, and the reply comes back to
              the shared mailbox. Your name stays on it in the audit trail.
            </p>
          )}

          {/* Labels sit on the field's first line: a field can grow below it
              (chips wrapping, or the hint about text that isn't an address). */}
          <div className="flex items-start gap-2">
            <span className="w-9 shrink-0 pt-2 text-xs md:text-sm font-medium text-[var(--ink3)]">To</span>
            <div className="min-w-0 flex-1" data-testid="compose-to">
              <RecipientInput
                value={to}
                onChange={setTo}
                onDraftChange={keepLeftover.to}
                placeholder="Add recipients"
                autoFocus={!isReply}
                label="To"
                exclude={[...cc, ...bcc]}
              />
            </div>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-9 shrink-0 pt-2 text-xs md:text-sm font-medium text-[var(--ink3)]">Cc</span>
            <div className="min-w-0 flex-1" data-testid="compose-cc">
              <RecipientInput
                value={cc}
                onChange={setCc}
                onDraftChange={keepLeftover.cc}
                placeholder="Optional"
                label="Cc"
                exclude={[...to, ...bcc]}
              />
            </div>
            {!showBcc && (
              <button
                onClick={() => setShowBcc(true)}
                className="shrink-0 pt-2 text-xs font-medium text-[var(--ink3)] hover:text-[var(--ink2)]"
              >
                Bcc
              </button>
            )}
          </div>
          {showBcc && (
            <div className="flex items-start gap-2">
              <span className="w-9 shrink-0 pt-2 text-xs md:text-sm font-medium text-[var(--ink3)]">Bcc</span>
              <div className="min-w-0 flex-1" data-testid="compose-bcc">
                <RecipientInput
                  value={bcc}
                  onChange={setBcc}
                  onDraftChange={keepLeftover.bcc}
                  placeholder="Optional"
                  label="Bcc"
                  exclude={[...to, ...cc]}
                />
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <span className="w-9 shrink-0 text-xs md:text-sm font-medium text-[var(--ink3)]">Subj.</span>
            <input
              className={`${field} flex-1`}
              placeholder="Subject"
              aria-label="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>

          <RichTextEditor
            initialHtml={bodyHtml}
            onChange={(html, text) => {
              setBodyHtml(html);
              setBodyText(text);
            }}
            toolbarEnd={(editor) => (
              <div className="ml-auto flex items-center gap-1.5">
                <AletCheck editor={editor} host={dialog} mailboxId={sendAsMailboxId || undefined} disabled={busy} />
                <Sketch
                  editor={editor}
                  host={dialog}
                  mailboxId={sendAsMailboxId || undefined}
                  disabled={busy}
                  subject={subject}
                  onSubject={setSubject}
                />
              </div>
            )}
          />

          {/* The original, sent below the reply; collapsed like a mail client's "…" */}
          {quote && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--s2)]" data-testid="compose-quote">
              <button
                type="button"
                onClick={() => setShowQuote((value) => !value)}
                className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs text-[var(--ink3)] hover:text-[var(--ink2)]"
              >
                {showQuote ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span className="truncate">{quote.heading}</span>
              </button>
              {showQuote && (
                <div className="max-h-60 overflow-y-auto border-t border-[var(--border)] px-3 py-2">
                  <div className="whitespace-pre-wrap break-words border-l-2 border-[var(--border)] pl-3 text-xs text-[var(--ink2)]">
                    {quote.text || "(no text)"}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === "forward" && (srcMsg?.attachments?.length ?? 0) > 0 && (
            <p className="text-xs text-[var(--ink3)]">
              The original&apos;s attachments aren&apos;t included in a forward. Download
              them and attach them here to send them on.
            </p>
          )}

          {/* Attached files list */}
          {attachmentCount > 0 && (
            <div data-testid="compose-attachments">
              <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink3)]">
                {attachmentCount} file{attachmentCount > 1 ? "s" : ""} · {formatBytes(totalSize)}
                {uploading ? " · uploading…" : ""}
              </div>
              {/* A preview of each file the moment it is attached — before it
                  uploads, from the browser's own copy; afterwards from the draft. */}
              <div className="flex flex-wrap gap-3">
                {attached.map((attachment, index) => (
                  <AttachmentTile
                    key={attachment.id}
                    item={previewItems[index]}
                    testId="compose-attachment"
                    onOpen={() => setPreviewIndex(index)}
                    onRemove={() => void removeAttached(attachment)}
                  />
                ))}
                {files.map((file, i) => (
                  <AttachmentTile
                    key={`${file.name}-${file.size}-${i}`}
                    item={previewItems[attached.length + i]}
                    testId="compose-attachment"
                    uploading={uploading}
                    note={noRoomFiles.includes(file) ? "No room in mailbox" : null}
                    onOpen={() => setPreviewIndex(attached.length + i)}
                    onRemove={() => removeFile(file)}
                  />
                ))}
              </div>
            </div>
          )}

          {notice && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${notice.kind === "err"
                ? "border-[var(--crit)]/30 bg-[var(--crit-soft)] text-[var(--crit)]"
                : notice.kind === "gate"
                  ? "border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[var(--warn)]"
                  : "border-[var(--ok)]/30 bg-[var(--ok-soft)] text-[var(--ok)]"
                }`}
            >
              {notice.kind === "err" ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              ) : notice.kind === "gate" ? (
                <Save className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span>{notice.text}</span>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] px-5 py-3">
          <SendMenu
            pending={busy}
            onSendNow={() => void run("send")}
            onSchedule={(date) => void run("schedule", date)}
          />

          <button onClick={() => void run("draft")} disabled={busy} className="zoiko-btn disabled:opacity-50">
            <Save className="h-4 w-4" /> Save draft
          </button>

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            data-testid="compose-file-input"
            onChange={(e) => {
              // addFiles copies the list before its first await, so clearing
              // the input straight after is safe.
              void addFiles(e.target.files);
              e.target.value = ""; // allow re-selecting same file
            }}
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            className="zoiko-btn sm"
            title="Attach files"
          >
            <Paperclip className="h-4 w-4" />
            <span className="hidden sm:inline">Attach</span>
          </button>
        </div>
      </div>

      {/* The attached files' viewer, over the composer. */}
      {/* Mounted even when the last file has just been taken off: the viewer
          then closes itself, so a later file doesn't reopen it. */}
      {previewIndex !== null && (
        <FilePreview items={previewItems} startIndex={previewIndex} onClose={() => setPreviewIndex(null)} />
      )}

      <Modal
        open={askingToClose}
        onClose={keepEditing}
        title="Close this email?"
        size="sm"
        footer={
          <>
            <button type="button" className="zoiko-btn crit" onClick={finish}>
              {draftId ? "Discard changes" : "Discard"}
            </button>
            <button type="button" className={`zoiko-btn ${to.length > 0 ? "" : "pri"}`} onClick={keepEditing}>
              Keep editing
            </button>
            {to.length > 0 && (
              <button
                type="button"
                className="zoiko-btn pri"
                onClick={() => {
                  setAskingToClose(false);
                  void run("draft");
                }}
              >
                Save to Drafts
              </button>
            )}
          </>
        }
      >
        <p className="text-sm text-[var(--ink2)]">
          {to.length > 0
            ? "Your latest changes aren't in Drafts yet. If you discard them, they can't be brought back."
            : "Your changes aren't saved. To keep this email in Drafts, go back and add at least one recipient."}
        </p>
      </Modal>
    </div>
  );
}

export default ComposeModal;

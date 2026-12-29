import { ApiError } from "./api-client";

/**
 * Which files the composer accepts — the same list the server enforces
 * (Backend/src/modules/mail/attachment-types.ts), so a file is refused here,
 * with the reason, before it is uploaded. The server stays the authority; this
 * only saves a round trip and offers the right formats in the file picker.
 */
export const ATTACHMENT_EXTENSIONS = [
  "pdf", "doc", "docx", "odt", "rtf",
  "xls", "xlsx", "ods", "csv",
  "ppt", "pptx", "odp",
  "txt", "log", "md", "json", "ics", "eml",
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "heic",
  "mp3", "wav", "m4a", "ogg", "mp4", "mov", "webm",
  "zip", "7z", "rar", "gz", "tar",
] as const;

/** The file picker's filter. By extension: browsers report types unreliably. */
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`).join(",");

/** The server's default limit (ATTACHMENT_MAX_SIZE_BYTES); it says so itself if set lower. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** Why a file can't be attached, or null when it can. */
export function attachmentProblem(file: File): string | null {
  const dot = file.name.lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!extension) return `${file.name}: add an extension that says what the file is.`;
  if (!(ATTACHMENT_EXTENSIONS as readonly string[]).includes(extension)) {
    return `${file.name}: .${extension} files can't be attached.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > ATTACHMENT_MAX_BYTES) {
    return `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; attachments can be up to ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB each.`;
  }
  return null;
}

/**
 * Why a .zip can't be attached, judged from its first bytes, or null when it
 * starts like a ZIP. Catches a renamed file (a program called invoice.zip) or
 * a damaged download before it is uploaded. Opening the archive, and checking
 * what is inside it, is the server's job: it reads the whole file.
 */
export async function zipSignatureProblem(file: File): Promise<string | null> {
  if (!/\.zip$/i.test(file.name) || file.size === 0) return null;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  // "PK\x03\x04" begins every ZIP with files in it; "PK\x05\x06" is an empty one.
  const isZip = head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 0x03 && head[3] === 0x04) || (head[2] === 0x05 && head[3] === 0x06));
  if (isZip) return null;
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x07 && head[3] === 0x08) {
    return `${file.name} is one part of a split archive, which can't be attached. Zip the files again as a single archive.`;
  }
  return `${file.name} isn't a ZIP archive — it may be damaged, or a different kind of file renamed to .zip.`;
}

/**
 * Whether an upload failed because the mailbox has no room left. That is
 * not the file's fault: it stays on the message until space is freed or the
 * person removes it. (The other 413, a file over the size limit, is.)
 */
export function isStorageFull(error: unknown): error is ApiError {
  if (!(error instanceof ApiError) || error.status !== 413) return false;
  const details = error.details;
  return !Array.isArray(details) && details?.reason === "MAILBOX_STORAGE_FULL";
}

/**
 * Whether the server refused an upload because of the file itself — its
 * type, size or contents — rather than failing. Trying again won't help;
 * the file has to be removed or replaced.
 */
export function isFileRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && [400, 413, 415, 422].includes(error.status) && !isStorageFull(error);
}

/**
 * Whether a failed request may have done its work anyway, or failed only
 * for a moment — so trying again with the same Idempotency-Key is right: the
 * server either does it now or replays the answer it already gave. A clear
 * refusal (a 4xx about the request itself) is not retried.
 */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0) return true; // never reached, or the answer was lost
  if (error.status >= 500) return true;
  return error.code === "IDEMPOTENCY_REQUEST_IN_PROGRESS";
}

/** Runs `attempt` until it succeeds or fails for good, waiting a little longer each time. */
export async function withRetry<T>(attempt: () => Promise<T>, tries = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await attempt();
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || i === tries - 1) break;
      await new Promise((resolve) => setTimeout(resolve, 700 * 2 ** i));
    }
  }
  throw lastError;
}

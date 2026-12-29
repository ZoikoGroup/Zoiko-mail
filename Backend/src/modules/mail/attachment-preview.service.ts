import WordExtractor from "word-extractor";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { extensionOf } from "./attachment-types.js";
import { inspectZip, type ZipEntryInfo } from "./attachment-inspection.js";

/**
 * Readable previews of the formats a browser cannot draw.
 *
 * PDFs, images, video, audio and text the browser shows itself, and .docx is
 * drawn in the browser (docx-preview). A legacy Word .doc is a binary format
 * no browser library renders, so its text is extracted here and shown as a
 * text preview — the words of the document, without its layout, which is
 * what a reader needs to know whether to open it.
 *
 * A ZIP is listed: the files it holds, with their sizes, read from the same
 * inspection that decided it was safe to attach. Nothing is unpacked.
 */

/** Long documents are cut here; the rest is a download away. */
const MAX_PREVIEW_CHARS = 200_000;
/** Archive listings stop here; the counts still cover everything. */
const MAX_ARCHIVE_ENTRIES = 500;

export type AttachmentPreview =
  | { kind: "text"; text: string; truncated: boolean }
  | {
      kind: "archive";
      entries: ZipEntryInfo[];
      /** Files at every level, folders not counted. */
      fileCount: number;
      /** What the files unpack to, as the archive states it. */
      totalSize: number;
      /** Some files are password-protected: their names were checked, not their contents. */
      encrypted: boolean;
      nestedArchives: number;
      /** More entries than are listed. */
      truncated: boolean;
    };

/** Extensions this service can preview. */
const SERVER_PREVIEWABLE = new Set(["doc", "zip"]);

export function canPreviewOnServer(fileName: string): boolean {
  return SERVER_PREVIEWABLE.has(extensionOf(fileName));
}

async function previewArchive(data: Buffer): Promise<AttachmentPreview> {
  const verdict = await inspectZip(data);
  if (!verdict.ok) {
    throw new AppError(verdict.reason, 422, ErrorCodes.ATTACHMENT_BLOCKED, {
      check: verdict.code,
      ...(verdict.entry ? { entry: verdict.entry } : {}),
    });
  }
  const archive = verdict.archive!;
  return {
    kind: "archive",
    entries: archive.entries.slice(0, MAX_ARCHIVE_ENTRIES),
    fileCount: archive.fileCount,
    totalSize: archive.totalSize,
    encrypted: archive.encrypted,
    nestedArchives: archive.nestedArchives,
    truncated: archive.entries.length > MAX_ARCHIVE_ENTRIES,
  };
}

/** A .doc file's text, or a .zip file's listing. */
export async function previewDocument(fileName: string, data: Buffer): Promise<AttachmentPreview> {
  if (!canPreviewOnServer(fileName)) {
    throw new AppError("There is no server preview for this file type", 415, ErrorCodes.VALIDATION_ERROR);
  }
  if (extensionOf(fileName) === "zip") return previewArchive(data);
  let body: string;
  try {
    const document = await new WordExtractor().extract(data);
    body = [document.getHeaders({ includeFooters: false }), document.getBody(), document.getFootnotes()]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join("\n\n");
  } catch {
    // A damaged file, or one that is not really a Word document.
    throw new AppError("This document couldn't be read for a preview. Download it to open it.", 422, ErrorCodes.VALIDATION_ERROR);
  }
  const text = body.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n");
  return {
    kind: "text",
    text: text.slice(0, MAX_PREVIEW_CHARS),
    truncated: text.length > MAX_PREVIEW_CHARS,
  };
}

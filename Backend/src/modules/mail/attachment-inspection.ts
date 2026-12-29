import * as zlib from "node:zlib";
import { extensionOf } from "./attachment-types.js";

/**
 * What is inside an attachment, read from its bytes rather than its name.
 *
 * attachment-types.ts decides by extension, which is right for choosing how a
 * file is stored and previewed but says nothing about what it really is. A
 * program renamed "invoice.zip" passes an extension check, and a real ZIP can
 * carry a program, a path that escapes the folder it is unpacked into, or a
 * few kilobytes that unpack to gigabytes. Those are the ways archives are used
 * to deliver malware, so a ZIP is opened here — its directory read and checked
 * against the files it describes, every entry unpacked and measured, archives
 * inside it opened in turn — before it is stored, and again when one arrives
 * from outside.
 *
 * Nothing the archive says about itself is taken on trust. Every entry is
 * really unpacked (streamed off the main thread, and thrown away as it goes),
 * so a size the directory understates is caught the moment the output passes
 * it. Extractors disagree about which parts of a ZIP to believe — the end
 * record or a later one, the directory or the headers in front of each file,
 * the raw name or a Unicode field — so an archive is accepted only when every
 * reading gives the same files: one end record, ending the file; a directory
 * that ends exactly where it should; each header agreeing with its directory
 * entry, names and sizes included; and the files laid end to end with nothing
 * unlisted, shared or left over between them. Only the first bytes of each
 * entry are kept, to see what it is, and a nested archive whole, under a hard
 * cap, to open it.
 */

/** Entries listed in one archive, nested ones included. */
export const ZIP_MAX_ENTRIES = 5_000;
/** What all entries may unpack to — stated, and then measured. */
export const ZIP_MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
/** Above this unpacked size an entry is checked for an implausible ratio. */
const BOMB_MIN_ENTRY_BYTES = 10 * 1024 * 1024;
/** Real files rarely compress past ~100:1; zip bombs reach thousands. */
const BOMB_MAX_RATIO = 200;
/** Archives inside archives are opened this many levels deep, then refused. */
export const ZIP_MAX_NESTING = 3;
/** A nested archive is opened only up to this size. */
const NESTED_MAX_BYTES = 25 * 1024 * 1024;
/** Unpacked bytes kept from the start of each entry, to see what it is. */
const HEAD_BYTES = 64 * 1024;
/** For a file that starts like a Windows program, enough to reach the header it points at. */
const PROGRAM_HEAD_BYTES = 1024 * 1024;
/** Longest entry name accepted, in bytes. Real archives stay far below it; longer ones only serve to slow checks down. */
const MAX_NAME_BYTES = 1024;

/**
 * Extensions refused inside an archive and on mail arriving from outside:
 * programs, installers, scripts and shortcuts that run when opened. Gmail's
 * published blocked list, plus the Unix shells.
 */
export const DANGEROUS_EXTENSIONS: ReadonlySet<string> = new Set([
  "ade", "adp", "apk", "appx", "appxbundle", "bat", "cab", "chm", "cmd", "com", "cpl",
  "diagcab", "diagcfg", "diagpack", "dll", "dmg", "ex", "ex_", "exe", "hta", "img", "ins",
  "iso", "isp", "jar", "jnlp", "js", "jse", "lib", "lnk", "mde", "mjs", "msc", "msi",
  "msix", "msixbundle", "msp", "mst", "nsh", "pif", "ps1", "psm1", "psd1", "scr", "sct",
  "shb", "sys", "vb", "vbe", "vbs", "vhd", "vhdx", "vxd", "wsc", "wsf", "wsh", "xll",
  "reg", "inf", "scf", "url", "application", "gadget", "msh", "msh1", "msh2", "mshxml",
  "sh", "bash", "zsh", "csh", "ksh", "command",
]);

/**
 * Formats that are ZIP files inside — Office and OpenDocument files, e-books,
 * Apple's iWork documents. They open in their own applications, never as an
 * archive, so they are not opened as one here (an e-book's scripts or a
 * presentation's 100 MB of video are what those files legitimately hold).
 */
const ZIP_BASED_DOCUMENTS: ReadonlySet<string> = new Set([
  "docx", "docm", "dotx", "dotm", "xlsx", "xlsm", "xltx", "xltm", "xlsb", "pptx", "pptm",
  "potx", "potm", "ppsx", "ppsm", "odt", "ods", "odp", "odg", "odf", "ott", "ots", "otp",
  "epub", "vsdx", "vsdm", "xps", "oxps", "3mf", "kmz", "pages", "numbers", "key",
]);

export type InspectionCode =
  | "NOT_A_ZIP"
  | "ZIP_CORRUPT"
  | "ZIP_SPLIT"
  | "ZIP_TOO_MANY_ENTRIES"
  | "ZIP_TOO_LARGE_UNPACKED"
  | "ZIP_BOMB"
  | "ZIP_UNSAFE_PATH"
  | "ZIP_SYMLINK"
  | "ZIP_NESTED_TOO_DEEP"
  | "ZIP_NESTED_ENCRYPTED"
  | "ZIP_NESTED_TOO_LARGE"
  /** An entry packed with a method that can't be unpacked here, so it can't be checked. */
  | "ZIP_UNREADABLE_ENTRY"
  | "EXECUTABLE_CONTENT"
  | "DANGEROUS_ENTRY"
  /** Inbound only: the attachment itself is a type that runs code (uploads refuse these by extension first). */
  | "DANGEROUS_FILE";

export interface ZipEntryInfo {
  /** The path inside the archive, `/`-separated; nested entries are prefixed with their archive's path and " › ". */
  name: string;
  directory: boolean;
  /** Unpacked size — measured, for every entry whose contents could be read. */
  size: number;
  compressedSize: number;
  encrypted: boolean;
}

export interface ZipSummary {
  entries: ZipEntryInfo[];
  /** Files (not folders) at every level. */
  fileCount: number;
  /** What everything unpacks to. */
  totalSize: number;
  /** Some entries are password-protected: their contents could not be checked, only their names. */
  encrypted: boolean;
  /** Archives found inside this one, and opened. */
  nestedArchives: number;
}

export type InspectionResult =
  | { ok: true; archive?: ZipSummary }
  | { ok: false; code: InspectionCode; reason: string; entry?: string };

class Refusal extends Error {
  constructor(readonly code: InspectionCode, readonly reason: string, readonly entry?: string) {
    super(reason);
  }
}

// ── Executable sniffing ──────────────────────────────────────────────────────

/**
 * What kind of program these bytes begin, or null.
 *
 * Only signatures with no false positives worth the name: a Windows PE
 * (MZ header *and* the PE signature it points at), ELF, and Mach-O including
 * universal binaries. A text file that happens to start with "MZ" is not a
 * program, which is why the PE signature is required as well.
 *
 * `totalSize` is the size of the whole file when `head` is only its start: a
 * Windows header that points past what was read, yet inside the file, is
 * taken as a program — no document starts with "MZ" and a pointer a megabyte in.
 */
export function executableKind(head: Buffer, totalSize = head.length): string | null {
  if (head.length >= 0x40 && head[0] === 0x4d && head[1] === 0x5a) {
    const peOffset = head.readUInt32LE(0x3c);
    if (peOffset >= 0x40) {
      if (peOffset + 4 <= head.length) {
        if (head.readUInt32BE(peOffset) === 0x50450000) return "a Windows program";
      } else if (peOffset + 4 <= totalSize) {
        return "a Windows program";
      }
    }
  }
  if (head.length >= 4) {
    const magic = head.readUInt32BE(0);
    if (magic === 0x7f454c46) return "a Linux program";
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return "a macOS program";
    // A universal macOS binary, or a compiled Java class: the same four bytes.
    if (magic === 0xcafebabe) return "a compiled program";
  }
  return null;
}

// ── Names ────────────────────────────────────────────────────────────────────

/** IBM PC code page 437, bytes 0x80–0xFF: what ZIP names without the UTF-8 flag are written in. */
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

export function decodeCp437(bytes: Buffer): string {
  let text = "";
  for (const byte of bytes) text += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80];
  return text;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Node's own CRC-32 (Node 22.2 and later), else the table above. */
const nativeCrc32 = (zlib as { crc32?: (data: Uint8Array, value?: number) => number }).crc32;

/** CRC-32 of `bytes`, continuing from the CRC of what came before them. */
function crc32(bytes: Buffer, previous = 0): number {
  if (nativeCrc32) return nativeCrc32(bytes, previous) >>> 0;
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** The body of the first extra field with this id, or null. */
function findExtra(extra: Buffer, id: number): Buffer | null {
  for (let i = 0; i + 4 <= extra.length; ) {
    const length = extra.readUInt16LE(i + 2);
    if (i + 4 + length > extra.length) return null;
    if (extra.readUInt16LE(i) === id) return extra.subarray(i + 4, i + 4 + length);
    i += 4 + length;
  }
  return null;
}

/**
 * The Info-ZIP Unicode path field (0x7075), which Windows tools add for
 * non-ASCII names. `valid` only when it is version 1 and its checksum matches
 * the raw name — the rule extractors that honour it follow; others ignore it.
 */
function unicodePath(extra: Buffer, rawName: Buffer): { name: string; valid: boolean; field: Buffer } | null {
  const field = findExtra(extra, 0x7075);
  if (!field || field.length < 5) return null;
  if (field.length - 5 > MAX_NAME_BYTES) throw longName();
  return { name: field.subarray(5).toString("utf8"), valid: field[0] === 1 && field.readUInt32LE(1) === crc32(rawName), field };
}

/** `text` without trailing dots and spaces, which Windows drops from a name. A loop, not a regex: a regex backtracks on a long run of them. */
function trimDotsAndSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === "." || text[end - 1] === " ")) end -= 1;
  return text.slice(0, end);
}

/**
 * The name a path is written under, as extractors write it: empty and "."
 * segments are dropped ("evil.vbs/." is written as evil.vbs), and so are
 * segments Windows trims to nothing.
 */
function writtenBaseName(path: string): string {
  const segments = path.split(/[\\/]/);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (trimDotsAndSpaces(segments[i]!) !== "") return segments[i]!;
  }
  return "";
}

/**
 * The extensions a name can end up with once written to disk. Windows drops
 * a stream suffix ("run.vbs:x", "run.vbs::$DATA") and trailing dots and
 * spaces ("run.bat. "), so those leave a runnable file behind a harmless-looking
 * name. Compatibility forms (a full-width "．") are folded as well.
 */
export function extensionsOf(path: string): string[] {
  const base = writtenBaseName(path);
  const found = new Set<string>([extensionOf(base)]);
  for (const form of [base, base.normalize("NFKC")]) {
    found.add(extensionOf(trimDotsAndSpaces(form.split(":")[0]!)));
  }
  found.delete("");
  return [...found];
}

/** The first of these names that would be written as a file that runs code, and its extension. */
function dangerousExtension(names: readonly string[]): { name: string; extension: string } | null {
  for (const name of names) {
    for (const extension of extensionsOf(name)) if (DANGEROUS_EXTENSIONS.has(extension)) return { name, extension };
  }
  return null;
}

/** A path that, unpacked, would land outside the folder it was unpacked into. */
function unsafePath(name: string): boolean {
  if (name.includes("\0")) return true;
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return true;
  // ".." — and ".. " or "..", which Windows trims to it.
  return normalized.split("/").some((segment) => /^\.\.[. ]*$/.test(segment));
}

function startsLikeZip(bytes: Buffer): boolean {
  return bytes.length >= 4 && (bytes.readUInt32LE(0) === SIG_LOCAL || bytes.readUInt32LE(0) === SIG_EOCD);
}

// ── ZIP structure ────────────────────────────────────────────────────────────

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
/** Starts a split archive's first part, and (optionally) each data descriptor. */
const SIG_SPANNED = 0x08074b50;
const SIG_DIGITAL_SIGNATURE = 0x05054b50;

interface CentralEntry {
  /** What the entry is called, as shown. */
  name: string;
  /** Every name an extractor might write it under: the raw bytes read both ways, and the Unicode fields. */
  names: string[];
  rawName: Buffer;
  /** The directory's Unicode path field, byte for byte, to compare with the local header's. */
  unicodeField: Buffer | null;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  externalAttributes: number;
  madeByHost: number;
  zip64: boolean;
  /** Where its compressed bytes start, once the local header has been checked. */
  start: number;
}

const damaged = (entry?: string) => new Refusal("ZIP_CORRUPT", "This ZIP file is damaged or incomplete.", entry);
const unlisted = () => new Refusal("ZIP_CORRUPT", "This ZIP file holds data its table of contents doesn't account for. It can't be attached.");
const split = () => new Refusal("ZIP_SPLIT", "This is one part of a split ZIP archive. Attach a single, complete .zip instead.");
function longName(): Refusal {
  return new Refusal("ZIP_UNSAFE_PATH", `A file in this ZIP has a name over ${MAX_NAME_BYTES.toLocaleString("en-US")} bytes long, which no ordinary archive needs. It can't be attached.`);
}

/** Signatures that would start a record of their own: none may hide in the archive's comment. */
const RECORD_SIGNATURES = [0x04034b50, 0x02014b50, 0x06054b50, 0x06064b50, 0x07064b50, 0x05054b50];

function u64(buffer: Buffer, offset: number): number {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
  return Number(value);
}

/**
 * The archive's end record: where the directory is and how many entries it
 * lists. Readers find it differently — the last signature in the file, or
 * the last whose comment fits — so it must be the only one that could be
 * meant: its comment runs exactly to the end of the file and hides no record
 * of its own. A ZIP64 record, when there is one, must sit right in front of
 * its locator (where some readers look) and be where the locator points
 * (where others look), and agree with the end record. The directory ends
 * exactly where the end records begin.
 */
function readDirectoryLocation(data: Buffer): { count: number; offset: number; size: number } {
  const lowest = Math.max(0, data.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = data.length - 22; i >= lowest; i -= 1) {
    if (data.readUInt32LE(i) === SIG_EOCD && i + 22 + data.readUInt16LE(i + 20) === data.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Refusal("ZIP_CORRUPT", "This ZIP file is damaged or incomplete: its table of contents is missing.");
  for (let i = eocd + 22; i + 4 <= data.length; i += 1) {
    if (data[i] === 0x50 && data[i + 1] === 0x4b && RECORD_SIGNATURES.includes(data.readUInt32LE(i))) throw unlisted();
  }

  const disk = data.readUInt16LE(eocd + 4);
  const directoryDisk = data.readUInt16LE(eocd + 6);
  const countOnDisk = data.readUInt16LE(eocd + 8);
  let count = data.readUInt16LE(eocd + 10);
  let size = data.readUInt32LE(eocd + 12);
  let offset = data.readUInt32LE(eocd + 16);
  if (disk !== 0 || directoryDisk !== 0) throw split();
  if (countOnDisk !== count) throw damaged();

  let directoryEnd = eocd;
  const locator = eocd - 20;
  if (locator >= 0 && data.readUInt32LE(locator) === SIG_ZIP64_LOCATOR) {
    const record = locator - 56;
    if (record < 0 || data.readUInt32LE(record) !== SIG_ZIP64_EOCD || u64(data, record + 4) !== 44 || u64(data, locator + 8) !== record) {
      throw damaged();
    }
    if (data.readUInt32LE(locator + 4) !== 0 || data.readUInt32LE(locator + 16) > 1) throw split();
    if (data.readUInt32LE(record + 16) !== 0 || data.readUInt32LE(record + 20) !== 0) throw split();
    const zip64Count = u64(data, record + 32);
    const zip64Size = u64(data, record + 40);
    const zip64Offset = u64(data, record + 48);
    // Every field the end record didn't leave at its maximum must say the same.
    if (u64(data, record + 24) !== zip64Count) throw damaged();
    if ((count !== 0xffff && count !== zip64Count) || (size !== 0xffffffff && size !== zip64Size) || (offset !== 0xffffffff && offset !== zip64Offset)) {
      throw damaged();
    }
    count = zip64Count;
    size = zip64Size;
    offset = zip64Offset;
    directoryEnd = record;
  } else if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw damaged();
  }
  if (offset + size !== directoryEnd) throw unlisted();
  return { count, offset, size };
}

function readCentralDirectory(data: Buffer): { entries: CentralEntry[]; directoryOffset: number } {
  const { count, offset, size } = readDirectoryLocation(data);
  if (count > ZIP_MAX_ENTRIES) {
    throw new Refusal("ZIP_TOO_MANY_ENTRIES", `This ZIP file lists ${count.toLocaleString("en-US")} files; attachments can hold up to ${ZIP_MAX_ENTRIES.toLocaleString("en-US")}.`);
  }
  const mismatch = () => new Refusal("ZIP_CORRUPT", "This ZIP file is damaged: its table of contents doesn't match its files.");
  const entries: CentralEntry[] = [];
  let cursor = offset;
  const end = offset + size;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== SIG_CENTRAL) throw mismatch();
    const madeByHost = data[cursor + 5]!;
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const crc = data.readUInt32LE(cursor + 16);
    let compressedSize = data.readUInt32LE(cursor + 20);
    let fileSize = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const externalAttributes = data.readUInt32LE(cursor + 38);
    let localOffset = data.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > end) throw damaged();
    if (nameLength > MAX_NAME_BYTES) throw longName();

    const rawName = data.subarray(nameStart, extraStart);
    const extra = data.subarray(extraStart, extraStart + extraLength);
    // Bit 11: the name is UTF-8. Otherwise it is in the old DOS code page,
    // unless a valid Unicode path field says what it really is. Every
    // reading is checked, whichever is shown: extractors differ on which they use.
    const unicode = unicodePath(extra, rawName);
    const utf8 = rawName.toString("utf8");
    const dos = decodeCp437(rawName);
    const name = (flags & 0x800) !== 0 ? utf8 : unicode?.valid ? unicode.name : dos;
    const names = [...new Set([name, utf8, dos, ...(unicode ? [unicode.name] : [])])];

    // ZIP64: the real sizes and offset, for each field the entry left at its maximum.
    const zip64 = fileSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff;
    if (zip64) {
      let found = false;
      for (let i = 0; i + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(i);
        const length = extra.readUInt16LE(i + 2);
        if (id === 0x0001) {
          let field = i + 4;
          const limit = field + length;
          const take = () => {
            if (field + 8 > limit) throw damaged();
            const value = u64(extra, field);
            field += 8;
            return value;
          };
          if (fileSize === 0xffffffff) fileSize = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (localOffset === 0xffffffff) localOffset = take();
          found = true;
          break;
        }
        i += 4 + length;
      }
      if (!found) throw damaged();
    }

    entries.push({
      name, names, rawName, unicodeField: unicode?.field ?? null, flags, method, crc,
      compressedSize, size: fileSize, localOffset, externalAttributes, madeByHost, zip64, start: 0,
    });
    cursor = next;
  }
  // The directory must be exactly the entries it counts: readers that walk it
  // by its byte size would list any it left out of the count.
  if (cursor + 6 <= end && data.readUInt32LE(cursor) === SIG_DIGITAL_SIGNATURE) cursor += 6 + data.readUInt16LE(cursor + 4);
  if (cursor !== end) throw mismatch();
  return { entries, directoryOffset: offset };
}

/**
 * Checks every entry's local header against the directory, and the layout of
 * the whole. Streaming extractors read the local headers in order and believe
 * them; this inspection reads the directory. So each header must say what its
 * directory entry says — name (Unicode field included), method, flags, CRC
 * and sizes, ZIP64 sizes too — and the files must lie end to end from the
 * start of the archive to the directory: each one's data, then its data
 * descriptor if it has one (agreeing as well), then the next file. Entries
 * that share or overlap their data are how the smallest zip bombs are built;
 * a gap is where a file no directory lists would hide.
 */
function checkLayout(data: Buffer, entries: CentralEntry[], directoryOffset: number): void {
  const mismatch = (entry: string) => new Refusal("ZIP_CORRUPT", `This ZIP file is damaged: "${entry}" isn't stored the way its table of contents says.`, entry);
  for (const entry of entries) {
    const at = entry.localOffset;
    if (at + 30 > data.length || data.readUInt32LE(at) !== SIG_LOCAL) {
      throw new Refusal("ZIP_CORRUPT", "This ZIP file is damaged: a file inside it can't be found.", entry.name);
    }
    const localFlags = data.readUInt16LE(at + 6);
    const localMethod = data.readUInt16LE(at + 8);
    const localCrc = data.readUInt32LE(at + 14);
    let localCompressed = data.readUInt32LE(at + 18);
    let localSize = data.readUInt32LE(at + 22);
    const nameLength = data.readUInt16LE(at + 26);
    const extraLength = data.readUInt16LE(at + 28);
    if (at + 30 + nameLength + extraLength > data.length) throw damaged(entry.name);
    const localName = data.subarray(at + 30, at + 30 + nameLength);
    const localExtra = data.subarray(at + 30 + nameLength, at + 30 + nameLength + extraLength);
    // Encryption and "sizes follow the data" must match: each changes how a
    // reader finds where the file ends.
    if (!localName.equals(entry.rawName) || localMethod !== entry.method || (localFlags & 0x9) !== (entry.flags & 0x9)) {
      throw mismatch(entry.name);
    }
    // Some extractors name the file from the local header's Unicode field,
    // others from the directory's: both, or neither, and the same.
    const localUnicode = unicodePath(localExtra, localName);
    if ((localUnicode === null) !== (entry.unicodeField === null) || (localUnicode && !localUnicode.field.equals(entry.unicodeField!))) {
      throw mismatch(entry.name);
    }
    if (localCompressed === 0xffffffff || localSize === 0xffffffff) {
      // In a local header the ZIP64 field holds both sizes, and readers that
      // stream take the file's length from it.
      const field = findExtra(localExtra, 0x0001);
      if (!field || field.length < 16) throw mismatch(entry.name);
      localSize = u64(field, 0);
      localCompressed = u64(field, 8);
    }
    const sizesFollow = (localFlags & 0x8) !== 0;
    const sizesAgree = localCompressed === entry.compressedSize && localSize === entry.size && localCrc === entry.crc;
    // With the sizes after the data, the header may leave them at zero.
    if (!sizesAgree && !(sizesFollow && localCompressed === 0 && localSize === 0 && (localCrc === 0 || localCrc === entry.crc))) {
      throw mismatch(entry.name);
    }
    entry.start = at + 30 + nameLength + extraLength;
    if (entry.start + entry.compressedSize > data.length) throw damaged(entry.name);
  }

  const ordered = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  let expected = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const entry = ordered[i]!;
    if (entry.localOffset !== expected) {
      if (entry.localOffset < expected) {
        throw new Refusal("ZIP_BOMB", `This ZIP file is built so that files inside it share the same data, the way zip bombs are made. It can't be attached.`, entry.name);
      }
      throw unlisted();
    }
    const dataEnd = entry.start + entry.compressedSize;
    const nextStart = i + 1 < ordered.length ? ordered[i + 1]!.localOffset : directoryOffset;
    if (dataEnd > nextStart) {
      throw new Refusal("ZIP_BOMB", `This ZIP file is built so that files inside it share the same data, the way zip bombs are made. It can't be attached.`, entry.name);
    }
    expected = (entry.flags & 0x8) !== 0 ? descriptorEnd(data, entry, dataEnd, nextStart) : dataEnd;
  }
  if (expected !== directoryOffset) throw unlisted();
}

/**
 * Where an entry's data descriptor ends: the one form of it — with or
 * without its signature, 32- or 64-bit sizes — that repeats the directory's
 * CRC and sizes and ends where the next file begins.
 */
function descriptorEnd(data: Buffer, entry: CentralEntry, at: number, nextStart: number): number {
  for (const signed of [true, false]) {
    for (const wide of [false, true]) {
      let p = at;
      if (signed) {
        if (p + 4 > data.length || data.readUInt32LE(p) !== SIG_SPANNED) continue;
        p += 4;
      }
      const end = p + 4 + (wide ? 16 : 8);
      if (end !== nextStart || end > data.length) continue;
      const compressed = wide ? u64(data, p + 4) : data.readUInt32LE(p + 4);
      const size = wide ? u64(data, p + 12) : data.readUInt32LE(p + 8);
      if (data.readUInt32LE(p) === entry.crc && compressed === entry.compressedSize && size === entry.size) return end;
    }
  }
  throw new Refusal("ZIP_CORRUPT", `This ZIP file is damaged: "${entry.name}" isn't stored the way its table of contents says.`, entry.name);
}

/**
 * The Unix file mode, kept in the high 16 bits of the attributes. Read
 * whatever system the archive says made it: Info-ZIP's unzip applies it for
 * many (Unix, macOS, Atari, VMS, BeOS, and DOS archives from PKZip for Unix).
 */
function unixMode(entry: CentralEntry): number {
  return entry.externalAttributes >>> 16;
}

function isSymlink(entry: CentralEntry): boolean {
  return (unixMode(entry) & 0o170000) === 0o120000;
}

function isExecutableScript(entry: CentralEntry, head: Buffer): boolean {
  if (head.length < 2 || head[0] !== 0x23 || head[1] !== 0x21) return false; // "#!"
  return (unixMode(entry) & 0o111) !== 0;
}

interface Budget {
  entries: number;
  /** As the directories state it. */
  declared: number;
  /** As actually unpacked. */
  unpacked: number;
}

interface EntryContent {
  /** The first bytes, enough to tell what the entry is. */
  head: Buffer;
  /** Every byte, when asked for (a nested archive), else null. */
  whole: Buffer | null;
}

const tooLarge = () => new Refusal("ZIP_TOO_LARGE_UNPACKED", "This ZIP file unpacks to more than 1 GB. Split it into smaller archives.");
const understated = (shown: string) =>
  new Refusal("ZIP_BOMB", `"${shown}" unpacks to more than the archive says it does, the way a "zip bomb" does. It can't be attached.`, shown);

/**
 * Whether a stored entry whose sizes follow its data could be read as ending
 * early. A streaming reader can't know where such an entry ends, so it looks
 * for the descriptor's signature followed by the CRC of what it has read so
 * far; if that appears inside the data, the reader stops there and reads
 * what follows as further files.
 */
const SPANNED_BYTES = Buffer.from([0x50, 0x4b, 0x07, 0x08]);

function endsEarlyForStreamingReaders(data: Buffer, entry: CentralEntry): boolean {
  const end = entry.start + entry.compressedSize;
  let crc = 0;
  let summed = entry.start;
  // Only where the signature appears is the CRC of what precedes it needed.
  for (let i = data.indexOf(SPANNED_BYTES, entry.start); i >= 0 && i < end; i = data.indexOf(SPANNED_BYTES, i + 1)) {
    crc = crc32(data.subarray(summed, i), crc);
    summed = i;
    if (i + 8 <= data.length && data.readUInt32LE(i + 4) === crc) return true;
  }
  return false;
}

/**
 * Unpacks an entry, streamed and off the main thread, measuring as it goes:
 * it stops the moment the output passes the size the directory gave, and an
 * entry that ends short of it is damaged. The compressed data must be used
 * up exactly: bytes after the end of the stream are what a streaming reader
 * would read as further files. `keepWhole` decides from the first bytes
 * whether every byte is kept (it may refuse instead).
 */
function readEntry(data: Buffer, entry: CentralEntry, shown: string, budget: Budget, keepWhole: (first: Buffer) => boolean): Promise<EntryContent> {
  const compressed = data.subarray(entry.start, entry.start + entry.compressedSize);
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) throw damaged(shown);
    if ((entry.flags & 0x8) !== 0 && endsEarlyForStreamingReaders(data, entry)) {
      throw new Refusal("ZIP_CORRUPT", `"${shown}" is stored so that some programs would read it as ending early, and what follows as other files. It can't be attached.`, shown);
    }
    budget.unpacked += entry.size;
    if (budget.unpacked > ZIP_MAX_UNPACKED_BYTES) throw tooLarge();
    return Promise.resolve({ head: compressed, whole: keepWhole(compressed) ? compressed : null });
  }
  return new Promise((resolve, reject) => {
    const inflater = zlib.createInflateRaw();
    const kept: Buffer[] = [];
    let keptBytes = 0;
    let size = 0;
    let headLimit = HEAD_BYTES;
    let whole: boolean | null = null;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      inflater.destroy();
      reject(error);
    };
    inflater.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      budget.unpacked += chunk.length;
      if (size > entry.size) return fail(understated(shown));
      if (budget.unpacked > ZIP_MAX_UNPACKED_BYTES) return fail(tooLarge());
      if (whole === null) {
        try {
          whole = keepWhole(chunk);
        } catch (error) {
          return fail(error);
        }
        if (chunk.length >= 2 && chunk[0] === 0x4d && chunk[1] === 0x5a) headLimit = PROGRAM_HEAD_BYTES;
      }
      if (whole || keptBytes < headLimit) {
        kept.push(chunk);
        keptBytes += chunk.length;
      }
    });
    inflater.on("end", () => {
      if (settled) return;
      settled = true;
      if (size !== entry.size) {
        reject(new Refusal("ZIP_CORRUPT", `"${shown}" is damaged: it doesn't unpack to the size the archive gives.`, shown));
        return;
      }
      // bytesWritten: the compressed bytes the stream actually used.
      if (inflater.bytesWritten !== compressed.length) {
        reject(new Refusal("ZIP_CORRUPT", `"${shown}" carries data after its end that some programs would read as other files. It can't be attached.`, shown));
        return;
      }
      const bytes = Buffer.concat(kept);
      resolve({ head: bytes.subarray(0, headLimit), whole: whole ? bytes : null });
    });
    inflater.on("error", () => fail(new Refusal("ZIP_CORRUPT", `"${shown}" is damaged and can't be read.`, shown)));
    inflater.end(compressed);
  });
}

async function inspectLevel(data: Buffer, prefix: string, depth: number, budget: Budget, summary: ZipSummary): Promise<void> {
  if (data.length < 4) throw new Refusal("NOT_A_ZIP", "This file isn't a ZIP archive, whatever its name says.");
  const signature = data.readUInt32LE(0);
  if (signature === SIG_SPANNED) {
    throw new Refusal("ZIP_SPLIT", "This is one part of a split ZIP archive. Attach a single, complete .zip instead.");
  }
  // An empty archive is just the end record; anything else starts with a
  // file. Bytes in front of the first file are how self-extracting programs
  // are built, so they are refused rather than skipped.
  if (signature !== SIG_LOCAL && signature !== SIG_EOCD) {
    const program = executableKind(data);
    throw program
      ? new Refusal("EXECUTABLE_CONTENT", `This file is ${program} (a self-extracting archive), not a ZIP file. Programs can't be attached.`)
      : new Refusal("NOT_A_ZIP", "This file isn't a ZIP archive, whatever its name says.");
  }

  const { entries, directoryOffset } = readCentralDirectory(data);
  budget.entries += entries.length;
  if (budget.entries > ZIP_MAX_ENTRIES) {
    throw new Refusal("ZIP_TOO_MANY_ENTRIES", `This ZIP file holds more than ${ZIP_MAX_ENTRIES.toLocaleString("en-US")} files, counting the archives inside it.`);
  }
  checkLayout(data, entries, directoryOffset);

  for (const entry of entries) {
    const shown = `${prefix}${entry.name}`;
    // A folder only if every reading of the name says so: a name that is a
    // folder one way and a file another would skip the checks below for a
    // file some program writes.
    const folderReadings = entry.names.map((name) => name.endsWith("/") || name.endsWith("\\"));
    const directory = folderReadings.every(Boolean);
    if (!directory && folderReadings.some(Boolean)) {
      throw new Refusal("ZIP_CORRUPT", `"${shown}" is a folder under one reading of its name and a file under another. It can't be attached.`, shown);
    }
    const encrypted = (entry.flags & 0x1) !== 0;

    if (entry.names.some(unsafePath)) {
      throw new Refusal("ZIP_UNSAFE_PATH", `"${shown}" would unpack outside the folder it's opened in. Archives with paths like this can't be attached.`, shown);
    }
    if (isSymlink(entry)) {
      throw new Refusal("ZIP_SYMLINK", `"${shown}" is a link to another location on the computer. Archives containing links can't be attached.`, shown);
    }

    // What the archive claims, checked first because it is free; what it
    // really holds is measured below.
    budget.declared += entry.size;
    if (budget.declared > ZIP_MAX_UNPACKED_BYTES) throw tooLarge();
    if (entry.size > BOMB_MIN_ENTRY_BYTES && entry.size / Math.max(entry.compressedSize, 1) > BOMB_MAX_RATIO) {
      throw new Refusal("ZIP_BOMB", `"${shown}" unpacks to far more than its size suggests, the way a "zip bomb" does. It can't be attached.`, shown);
    }

    summary.entries.push({ name: shown, directory, size: entry.size, compressedSize: entry.compressedSize, encrypted });
    if (directory) {
      // A folder holds nothing itself; data stored under a folder's name is
      // data no check would look at.
      if (entry.size !== 0) {
        throw new Refusal("ZIP_CORRUPT", `"${shown}" is a folder that carries data of its own. It can't be attached.`, shown);
      }
      if (!encrypted) {
        if (entry.method !== 0 && entry.method !== 8) {
          throw new Refusal("ZIP_UNREADABLE_ENTRY", `"${shown}" is packed with a compression method that can't be checked. Re-create the archive with standard ZIP compression and attach it again.`, shown);
        }
        await readEntry(data, entry, shown, budget, () => false);
      }
      continue;
    }
    summary.fileCount += 1;
    summary.totalSize += entry.size;
    if (encrypted) summary.encrypted = true;

    const dangerous = dangerousExtension(entry.names);
    if (dangerous) {
      // Named as the extractor would write it, when that differs from the name shown.
      const written = dangerous.name === entry.name ? shown : `${prefix}${dangerous.name}`;
      throw new Refusal("DANGEROUS_ENTRY", `"${written}" is a .${dangerous.extension} file, which can run code when opened. Archives containing programs or scripts can't be attached.`, shown);
    }
    const extensions = entry.names.flatMap(extensionsOf);
    const namedZip = extensions.includes("zip");
    const document = !namedZip && extensions.some((e) => ZIP_BASED_DOCUMENTS.has(e));

    // Password-protected contents can't be read; their names were checked above.
    if (encrypted) {
      if (namedZip) {
        throw new Refusal("ZIP_NESTED_ENCRYPTED", `"${shown}" is a password-protected archive inside the archive, so what it holds can't be checked. It can't be attached.`, shown);
      }
      continue;
    }
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Refusal("ZIP_UNREADABLE_ENTRY", `"${shown}" is packed with a compression method that can't be checked. Re-create the archive with standard ZIP compression and attach it again.`, shown);
    }

    // An archive inside is recognised by its bytes, whatever it is called;
    // documents that are ZIP files inside are left closed.
    let nested = false;
    const content = await readEntry(data, entry, shown, budget, (first) => {
      if (document || !(namedZip || startsLikeZip(first))) return false;
      if (depth + 1 >= ZIP_MAX_NESTING) {
        throw new Refusal("ZIP_NESTED_TOO_DEEP", `"${shown}" is an archive nested ${ZIP_MAX_NESTING} levels deep. Unpack some levels and attach it again.`, shown);
      }
      if (entry.size > NESTED_MAX_BYTES) {
        throw new Refusal("ZIP_NESTED_TOO_LARGE", `"${shown}" is an archive inside the archive too large to check (over ${NESTED_MAX_BYTES / 1024 / 1024} MB unpacked). Attach it on its own.`, shown);
      }
      nested = true;
      return true;
    });

    const program = executableKind(content.head, entry.size);
    if (program) {
      throw new Refusal("EXECUTABLE_CONTENT", `"${shown}" is ${program}, whatever its name says. Archives containing programs can't be attached.`, shown);
    }
    if (isExecutableScript(entry, content.head)) {
      throw new Refusal("EXECUTABLE_CONTENT", `"${shown}" is a script marked to run as a program. Archives containing programs or scripts can't be attached.`, shown);
    }

    if (nested && content.whole) {
      if (!startsLikeZip(content.whole)) throw new Refusal("ZIP_CORRUPT", `"${shown}" is damaged and can't be opened.`, shown);
      summary.nestedArchives += 1;
      await inspectLevel(content.whole, `${shown} › `, depth + 1, budget, summary);
    }
  }
}

async function runInspection(data: Buffer): Promise<InspectionResult> {
  const summary: ZipSummary = { entries: [], fileCount: 0, totalSize: 0, encrypted: false, nestedArchives: 0 };
  try {
    await inspectLevel(data, "", 0, { entries: 0, declared: 0, unpacked: 0 }, summary);
    return { ok: true, archive: summary };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, reason: error.reason, entry: error.entry };
    // A malformed archive can make any read run off the end.
    if (error instanceof RangeError) return { ok: false, code: "ZIP_CORRUPT", reason: "This ZIP file is damaged or incomplete." };
    throw error;
  }
}

/**
 * One inspection per buffer: an upload previewed in the composer is checked by
 * the upload middleware and then listed from the same bytes, and inbound mail
 * for several workspaces carries the same attachment to each.
 */
const inspections = new WeakMap<Buffer, Promise<InspectionResult>>();

/** Opens a ZIP and says whether it is safe to pass on, and what it holds. */
export function inspectZip(data: Buffer): Promise<InspectionResult> {
  let inspection = inspections.get(data);
  if (!inspection) {
    inspection = runInspection(data);
    inspections.set(data, inspection);
  }
  return inspection;
}

/** Whether these bytes are to be opened as a ZIP: named one, or one inside and not a document format. */
export function opensAsZip(fileName: string, data: Buffer): boolean {
  const extensions = extensionsOf(fileName);
  if (extensions.includes("zip")) return true;
  return startsLikeZip(data) && !extensions.some((e) => ZIP_BASED_DOCUMENTS.has(e));
}

/**
 * Whether an attachment's bytes may be stored and passed on: no program under
 * any name, and for a ZIP — by name or by what the bytes are — nothing in it
 * that could do harm.
 */
export async function inspectAttachment(fileName: string, data: Buffer): Promise<InspectionResult> {
  if (opensAsZip(fileName, data)) return inspectZip(data);
  const program = executableKind(data);
  if (program) {
    return { ok: false, code: "EXECUTABLE_CONTENT", reason: `This file is ${program}, whatever its name says. Programs can't be attached.` };
  }
  return { ok: true };
}

/**
 * For mail arriving from outside, which is delivered whatever it carries:
 * whether an attachment must be blocked, and why. A blocked attachment is
 * stored (it is evidence) but never served.
 */
export async function inboundAttachmentThreat(fileName: string, data: Buffer): Promise<{ code: InspectionCode; reason: string } | null> {
  const dangerous = dangerousExtension([fileName]);
  if (dangerous) {
    return { code: "DANGEROUS_FILE", reason: `.${dangerous.extension} files can run code when opened.` };
  }
  const verdict = await inspectAttachment(fileName, data);
  return verdict.ok ? null : { code: verdict.code, reason: verdict.reason };
}

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { attachmentStorage } from "../src/modules/mail/attachment.storage.js";
import { decodeCp437, extensionsOf, inboundAttachmentThreat, inspectAttachment, inspectZip } from "../src/modules/mail/attachment-inspection.js";
import { authHeader, loginUser, registerUser } from "./helpers.js";
import { passwordProtectedZip, zip, zipBomb } from "./fixtures/threat-fixtures.js";
import {
  allDifferentials,
  bytesAfterDeflate,
  everydayShapes,
  folderByUnicodeField,
  localOnlyUnicodeName,
  longDottedName,
  twoEndRecords,
  twoZip64Records,
  unixModeFromOtherHost,
} from "./fixtures/zip-differentials.js";

/**
 * ZIP attachments, end to end: what the inspector accepts and refuses, and
 * the API around it — upload, refusal with a reason, the archive listing,
 * sending to a colleague and their byte-for-byte download.
 *
 * The "programs" here are only the first bytes of one (a PE, ELF or Mach-O
 * header): enough for a format check to recognise, nothing that runs.
 */

const app = createApp();
let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** The opening bytes of a Windows program: "MZ", and the "PE\0\0" signature e_lfanew points at. */
function windowsProgram(peOffset = 0x80): Buffer {
  const pe = Buffer.alloc(Math.max(256, peOffset + 64));
  pe.write("MZ", 0, "latin1");
  pe.writeUInt32LE(peOffset, 0x3c);
  pe.write("PE\0\0", peOffset, "latin1");
  return pe;
}
const LINUX_PROGRAM = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(57)]);
const MAC_PROGRAM = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(60)]);

/** Rewrites central-directory header `index` of an archive the fixture builder made. */
function patchCentral(archive: Buffer, index: number, patch: (header: Buffer) => void): Buffer {
  const out = Buffer.from(archive);
  let at = out.readUInt32LE(out.length - 22 + 16);
  for (let i = 0; i < index; i += 1) {
    at += 46 + out.readUInt16LE(at + 28) + out.readUInt16LE(at + 30) + out.readUInt16LE(at + 32);
  }
  patch(out.subarray(at, at + 46));
  return out;
}

/** Marks an entry as made on Unix with the given file mode (symlink, executable…). */
const unixMode = (archive: Buffer, index: number, mode: number) =>
  patchCentral(archive, index, (header) => {
    header.writeUInt16LE((3 << 8) | 20, 4);
    header.writeUInt32LE((mode * 0x10000) >>> 0, 38);
  });

/**
 * An archive laid out by hand, for the shapes an attacker builds and a normal
 * archiver never would: sizes that lie, names that differ between the local
 * header and the directory, directory entries that share one file's data, a
 * directory that counts fewer entries than it holds.
 */
interface RawEntry {
  name: string | Buffer;
  /** The bytes as stored: already compressed when `method` is 8. */
  data: Buffer;
  method?: number;
  /** The unpacked size the headers claim. */
  size?: number;
  /** Set bit 11 (UTF-8 name); default true. */
  utf8?: boolean;
  extra?: Buffer;
  /** A different name in the local header. */
  localName?: string | Buffer;
  /** No local header or data of its own: point at entry N's. */
  sharesWith?: number;
}
function rawZip(entries: RawEntry[], options: { count?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const offsets: number[] = [];
  let offset = 0;
  const bytes = (name: string | Buffer) => (typeof name === "string" ? Buffer.from(name, "utf8") : name);
  entries.forEach((entry, index) => {
    const name = bytes(entry.name);
    const extra = entry.extra ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const flags = entry.utf8 === false ? 0 : 0x0800;
    const size = entry.size ?? entry.data.length;
    const checksum = crc32(entry.data);
    if (entry.sharesWith === undefined) {
      const localName = bytes(entry.localName ?? entry.name);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(checksum, 14);
      local.writeUInt32LE(entry.data.length, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(localName.length, 26);
      local.writeUInt16LE(extra.length, 28);
      offsets[index] = offset;
      locals.push(local, localName, extra, entry.data);
      offset += 30 + localName.length + extra.length + entry.data.length;
    } else {
      offsets[index] = offsets[entry.sharesWith]!;
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offsets[index]!, 42);
    centrals.push(central, name, extra);
  });
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(options.count ?? entries.length, 8);
  end.writeUInt16LE(options.count ?? entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The Info-ZIP Unicode path field (0x7075) for `name`, checked against `raw` (or a wrong checksum). */
function unicodePathField(name: string, raw: Buffer, validChecksum = true): Buffer {
  const utf8 = Buffer.from(name, "utf8");
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + utf8.length, 2);
  field[4] = 1;
  field.writeUInt32LE(validChecksum ? crc32(raw) : (crc32(raw) ^ 0xffff) >>> 0, 5);
  return Buffer.concat([field, utf8]);
}

const ok = async (data: Buffer) => {
  const result = await inspectZip(data);
  if (!result.ok) throw new Error(`expected the archive to pass, got ${result.code}: ${result.reason}`);
  return result.archive!;
};
const refused = async (data: Buffer) => {
  const result = await inspectZip(data);
  if (result.ok) throw new Error("expected the archive to be refused");
  return result;
};

// ── The inspector ──────────────────────────────────────────────────────────

describe("ZIP inspection", () => {
  it("lists an ordinary archive — folders, stored and deflated files, UTF-8 names", async () => {
    const report = Buffer.from("%PDF-1.4\n" + "quarterly figures ".repeat(500));
    const archive = await ok(zip([
      { name: "Q4/", data: Buffer.alloc(0) },
      { name: "Q4/report.pdf", data: report, deflate: true },
      { name: "Q4/Résumé naïve.txt", data: Buffer.from("hello") },
      { name: "empty.txt", data: Buffer.alloc(0) },
    ]));
    expect(archive.fileCount).toBe(3);
    expect(archive.totalSize).toBe(report.length + 5);
    expect(archive.encrypted).toBe(false);
    expect(archive.nestedArchives).toBe(0);
    expect(archive.entries.map((e) => [e.name, e.directory])).toEqual([
      ["Q4/", true],
      ["Q4/report.pdf", false],
      ["Q4/Résumé naïve.txt", false],
      ["empty.txt", false],
    ]);
    expect(archive.entries[1]!.compressedSize).toBeLessThan(report.length);
  });

  it("accepts an empty archive", async () => {
    const empty = zip([]);
    expect(empty.length).toBe(22);
    expect(await ok(empty)).toMatchObject({ fileCount: 0, entries: [] });
  });

  it("refuses a program renamed to .zip, and a self-extracting program", async () => {
    expect(await refused(windowsProgram())).toMatchObject({ code: "EXECUTABLE_CONTENT" });
    const selfExtracting = Buffer.concat([windowsProgram(), zip([{ name: "a.txt", data: Buffer.from("a") }])]);
    expect(await refused(selfExtracting)).toMatchObject({ code: "EXECUTABLE_CONTENT" });
    expect(await inspectAttachment("invoice.zip", windowsProgram())).toMatchObject({ ok: false, code: "EXECUTABLE_CONTENT" });
  });

  it("refuses what isn't a ZIP, a damaged one, and one part of a split archive", async () => {
    expect(await refused(Buffer.from("this is plain text"))).toMatchObject({ code: "NOT_A_ZIP" });
    expect(await refused(Buffer.from("PK"))).toMatchObject({ code: "NOT_A_ZIP" });
    const whole = zip([{ name: "a.txt", data: Buffer.from("aaaa") }]);
    expect(await refused(whole.subarray(0, whole.length - 30))).toMatchObject({ code: "ZIP_CORRUPT" });
    const split = Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), whole]);
    expect(await refused(split)).toMatchObject({ code: "ZIP_SPLIT" });
    // A deflated entry whose stream is cut short.
    const stream = deflateRawSync(Buffer.from("a sentence that compresses ".repeat(50)));
    const cut = rawZip([{ name: "notes.txt", data: stream.subarray(0, 10), method: 8, size: 1350 }]);
    expect(await refused(cut)).toMatchObject({ code: "ZIP_CORRUPT", entry: "notes.txt" });
  });

  it("refuses programs and scripts inside, by name and by content, stored or compressed", async () => {
    for (const name of ["setup.exe", "run.bat", "macro.vbs", "install.msi", "tool.ps1", "SETUP.EXE", "deep/dir/payload.scr"]) {
      expect(await refused(zip([{ name, data: Buffer.from("harmless bytes") }]))).toMatchObject({ code: "DANGEROUS_ENTRY", entry: name });
    }
    for (const [data, deflate] of [[windowsProgram(), false], [windowsProgram(), true], [LINUX_PROGRAM, true], [MAC_PROGRAM, false]] as const) {
      const result = await refused(zip([{ name: "docs/invoice.pdf", data, deflate }]));
      expect(result).toMatchObject({ code: "EXECUTABLE_CONTENT", entry: "docs/invoice.pdf" });
    }
  });

  it("catches names Windows rewrites into a runnable file: trailing dots and spaces, stream suffixes", async () => {
    for (const name of ["run.bat.", "run.bat ", "run.vbs::$DATA", "x.lnk.", "run.js. . ", "notes.txt:hidden.exe", "evil．exe"]) {
      expect(await refused(zip([{ name, data: Buffer.from("x") }]))).toMatchObject({ code: "DANGEROUS_ENTRY" });
    }
    expect(await refused(zip([{ name: ".. /x.txt", data: Buffer.from("x") }]))).toMatchObject({ code: "ZIP_UNSAFE_PATH" });
    // The same rule for an attachment arriving from outside.
    for (const name of ["run.bat.", "run.vbs ", "x.hta.", "invoice.vbs::$DATA"]) {
      expect(await inboundAttachmentThreat(name, Buffer.from("x"))).toMatchObject({ code: "DANGEROUS_FILE" });
    }
    // A colon elsewhere is not a stream: a Mac file name stays harmless.
    expect((await ok(zip([{ name: "Notes: Q4.txt", data: Buffer.from("x") }]))).fileCount).toBe(1);
  });

  it("refuses paths that would land outside the folder, and links", async () => {
    for (const name of ["../evil.txt", "safe/../../evil.txt", "/etc/cron.d/job", "C:\\Windows\\evil.txt", "..\\evil.txt"]) {
      expect(await refused(zip([{ name, data: Buffer.from("x") }]))).toMatchObject({ code: "ZIP_UNSAFE_PATH" });
    }
    const link = unixMode(zip([{ name: "photos", data: Buffer.from("/home/user/.ssh") }]), 0, 0o120777);
    expect(await refused(link)).toMatchObject({ code: "ZIP_SYMLINK", entry: "photos" });
  });

  it("refuses a script marked executable, but not the same text without the mark", async () => {
    const script = Buffer.from("#!/bin/sh\necho hello\n");
    const plain = zip([{ name: "build", data: script }]);
    expect((await ok(unixMode(plain, 0, 0o100644))).fileCount).toBe(1);
    expect(await refused(unixMode(plain, 0, 0o100755))).toMatchObject({ code: "EXECUTABLE_CONTENT", entry: "build" });
  });

  it("refuses a decompression bomb by its ratio, without expanding it", async () => {
    const started = Date.now();
    expect(await refused(zipBomb())).toMatchObject({ code: "ZIP_BOMB", entry: "data.bin" });
    expect(Date.now() - started).toBeLessThan(2_000);
    // Large but honestly compressible data is fine: 12 MiB of random letters
    // deflates under 2:1, well inside the ratio a bomb needs.
    const words = Buffer.from(randomBytes(12 * 1024 * 1024).map((byte) => 97 + (byte % 26)));
    expect((await ok(zip([{ name: "big.txt", data: words, deflate: true }]))).totalSize).toBe(words.length);
  });

  it("measures what each entry really unpacks to, rather than trusting the size it states", async () => {
    // 200 MB of zeros claiming to be 1 KB: refused as soon as the output passes 1 KB.
    const started = Date.now();
    const bomb = rawZip([{ name: "data.bin", data: deflateRawSync(Buffer.alloc(200 * 1024 * 1024)), method: 8, size: 1024 }]);
    expect(await refused(bomb)).toMatchObject({ code: "ZIP_BOMB", entry: "data.bin" });
    expect(Date.now() - started).toBeLessThan(2_000);
    // An entry that unpacks to less than it claims is damaged.
    const short = rawZip([{ name: "notes.txt", data: deflateRawSync(Buffer.from("short")), method: 8, size: 4096 }]);
    expect(await refused(short)).toMatchObject({ code: "ZIP_CORRUPT", entry: "notes.txt" });
    // A stored entry whose two sizes disagree.
    expect(await refused(rawZip([{ name: "a.txt", data: Buffer.from("abc"), size: 10 }]))).toMatchObject({ code: "ZIP_CORRUPT" });
  });

  it("refuses entries that share one file's data — the small-file stall and the overlapping zip bomb", async () => {
    // A 1 MB archive inside, deflated to almost nothing, listed 400 times
    // under one local header with a size of 1: each entry would be unpacked
    // in full. Refused at once, before anything is unpacked.
    const shared = deflateRawSync(Buffer.alloc(1024 * 1024));
    const entries: RawEntry[] = [{ name: "part0.zip", data: shared, method: 8, size: 1 }];
    for (let i = 1; i < 400; i += 1) entries.push({ name: `part${i}.zip`, data: shared, method: 8, size: 1, sharesWith: 0 });
    const started = Date.now();
    expect(await refused(rawZip(entries))).toMatchObject({ code: "ZIP_CORRUPT" });
    expect(Date.now() - started).toBeLessThan(1_000);
    // The same name listed twice over the same data: overlapping entries.
    const twice = rawZip([
      { name: "data.txt", data: Buffer.from("hello") },
      { name: "data.txt", data: Buffer.from("hello"), sharesWith: 0 },
    ]);
    expect(await refused(twice)).toMatchObject({ code: "ZIP_BOMB" });
  });

  it("refuses an archive whose directory and files disagree about what it holds", async () => {
    // The directory counts one entry but holds two: readers that walk it by size see evil.vbs.
    const undercounted = rawZip([
      { name: "readme.txt", data: Buffer.from("read me") },
      { name: "evil.vbs", data: Buffer.from("x") },
    ], { count: 1 });
    expect(await refused(undercounted)).toMatchObject({ code: "ZIP_CORRUPT" });
    // A file a streaming extractor would unpack, missing from the directory.
    const listed = rawZip([{ name: "readme.txt", data: Buffer.from("read me") }]);
    const hidden = rawZip([{ name: "evil.vbs", data: Buffer.from("x") }]).subarray(0, 30 + 8 + 1);
    const withHidden = Buffer.concat([hidden, listed]);
    // Fix up the directory offsets of the listed entry, now further in.
    const shifted = Buffer.from(withHidden);
    const eocd = shifted.length - 22;
    const dirOffset = shifted.readUInt32LE(eocd + 16) + hidden.length;
    shifted.writeUInt32LE(dirOffset, eocd + 16);
    shifted.writeUInt32LE(hidden.length, dirOffset + 42);
    expect(await refused(shifted)).toMatchObject({ code: "ZIP_CORRUPT" });
    // The local header names the file differently from the directory.
    const renamed = rawZip([{ name: "a.txt", localName: "a.vbs", data: Buffer.from("x") }]);
    expect(await refused(renamed)).toMatchObject({ code: "ZIP_CORRUPT", entry: "a.txt" });
  });

  it("checks every name an extractor might use, and shows names written in the DOS code page correctly", async () => {
    // A Unicode path field saying .txt over a raw .vbs name — with a wrong checksum, and with a right one.
    for (const validChecksum of [false, true]) {
      const raw = Buffer.from("invoice.vbs");
      const archive = rawZip([{ name: raw, utf8: false, extra: unicodePathField("invoice.txt", raw, validChecksum), data: Buffer.from("x") }]);
      expect(await refused(archive)).toMatchObject({ code: "DANGEROUS_ENTRY" });
    }
    const traversal = Buffer.from("..\\..\\Startup\\x.vbs");
    expect(await refused(rawZip([{ name: traversal, utf8: false, extra: unicodePathField("x.txt", traversal), data: Buffer.from("x") }])))
      .toMatchObject({ code: "ZIP_UNSAFE_PATH" });
    // 7-Zip and older Windows write "résumé.pdf" in code page 437 without the UTF-8 flag.
    const dos = Buffer.from([0x72, 0x82, 0x73, 0x75, 0x6d, 0x82, 0x2e, 0x70, 0x64, 0x66]);
    expect((await ok(rawZip([{ name: dos, utf8: false, data: Buffer.from("%PDF") }]))).entries[0]!.name).toBe("résumé.pdf");
    // …and a valid Unicode field is what is shown.
    const valid = rawZip([{ name: Buffer.from("resume.pdf"), utf8: false, extra: unicodePathField("résumé.pdf", Buffer.from("resume.pdf")), data: Buffer.from("%PDF") }]);
    expect((await ok(valid)).entries[0]!.name).toBe("résumé.pdf");
    expect(decodeCp437(Buffer.from(Array.from({ length: 128 }, (_, i) => 0x80 + i)))).toHaveLength(128);
  });

  it("looks inside nested archives, names what it found, and stops at three levels", async () => {
    const inner = zip([{ name: "a.txt", data: Buffer.from("inner") }]);
    const nested = await ok(zip([{ name: "outer/inner.zip", data: inner, deflate: true }]));
    expect(nested.nestedArchives).toBe(1);
    expect(nested.entries.map((e) => e.name)).toEqual(["outer/inner.zip", "outer/inner.zip › a.txt"]);

    const hidden = zip([{ name: "inner.zip", data: zip([{ name: "payload.exe", data: Buffer.from("x") }]) }]);
    expect(await refused(hidden)).toMatchObject({ code: "DANGEROUS_ENTRY", entry: "inner.zip › payload.exe" });

    // Three levels counting the archive itself: outer › l1 › l2 is fine…
    const twoInside = zip([{ name: "l1.zip", data: zip([{ name: "l2.zip", data: inner }]) }]);
    expect((await ok(twoInside)).nestedArchives).toBe(2);
    // …one more is refused, naming the path to it.
    const threeInside = zip([{ name: "l1.zip", data: zip([{ name: "l2.zip", data: zip([{ name: "l3.zip", data: inner }]) }]) }]);
    expect(await refused(threeInside)).toMatchObject({ code: "ZIP_NESTED_TOO_DEEP", entry: "l1.zip › l2.zip › l3.zip" });
  });

  it("recognises an archive inside by its bytes, whatever it is called — but leaves Office documents closed", async () => {
    const payload = zip([{ name: "evil.vbs", data: Buffer.from("x") }]);
    for (const name of ["inner.bin", "inner.zip ", "photos"]) {
      expect(await refused(zip([{ name, data: payload, deflate: true }]))).toMatchObject({ code: "DANGEROUS_ENTRY", entry: `${name} › evil.vbs` });
    }
    // A Word document is a ZIP file too; it opens in Word, not as an archive.
    const docx = zip([{ name: "[Content_Types].xml", data: Buffer.from("<Types/>") }, { name: "word/document.xml", data: Buffer.from("<w:document/>") }]);
    expect(await ok(zip([{ name: "report.docx", data: docx }]))).toMatchObject({ nestedArchives: 0, fileCount: 1 });
    // At the top level the same: bytes decide, documents excepted.
    expect(await inspectAttachment("data.bin", payload)).toMatchObject({ ok: false, code: "DANGEROUS_ENTRY", entry: "evil.vbs" });
    expect(await inspectAttachment("bundle.zip ", payload)).toMatchObject({ ok: false, code: "DANGEROUS_ENTRY" });
    expect(await inspectAttachment("report.docx", docx)).toEqual({ ok: true });
  });

  it("refuses entries packed in a way it can't unpack, and programs whose header is far in", async () => {
    const program = windowsProgram();
    expect(await refused(rawZip([{ name: "photo.jpg", data: program, method: 12 }]))).toMatchObject({ code: "ZIP_UNREADABLE_ENTRY", entry: "photo.jpg" });
    const farHeader = windowsProgram(0x2000);
    expect(await refused(zip([{ name: "photo.jpg", data: farHeader }]))).toMatchObject({ code: "EXECUTABLE_CONTENT" });
    expect(await refused(zip([{ name: "photo.jpg", data: farHeader, deflate: true }]))).toMatchObject({ code: "EXECUTABLE_CONTENT" });
    expect(await inspectAttachment("photo.jpg", farHeader)).toMatchObject({ ok: false, code: "EXECUTABLE_CONTENT" });
  });

  it("lists password-protected files by name, but refuses a password-protected archive inside", async () => {
    const locked = await ok(passwordProtectedZip());
    expect(locked).toMatchObject({ encrypted: true, fileCount: 1 });
    expect(locked.entries[0]).toMatchObject({ name: "invoice.pdf", encrypted: true });
    // A dangerous name is refused even when the contents can't be read.
    expect(await refused(zip([{ name: "setup.exe", data: Buffer.from("x"), password: "pw" }]))).toMatchObject({ code: "DANGEROUS_ENTRY" });
    const lockedInner = zip([{ name: "inner.zip", data: zip([{ name: "a.txt", data: Buffer.from("a") }]), password: "pw" }]);
    expect(await refused(lockedInner)).toMatchObject({ code: "ZIP_NESTED_ENCRYPTED", entry: "inner.zip" });
  });

  it("refuses a program under any other name, and passes ordinary files", async () => {
    expect(await inspectAttachment("report.pdf", windowsProgram())).toMatchObject({ ok: false, code: "EXECUTABLE_CONTENT" });
    expect(await inspectAttachment("photo.png", LINUX_PROGRAM)).toMatchObject({ ok: false, code: "EXECUTABLE_CONTENT" });
    expect(await inspectAttachment("notes.txt", Buffer.from("MZ is just two letters here"))).toEqual({ ok: true });
    expect(await inspectAttachment("report.pdf", Buffer.from("%PDF-1.7\n..."))).toEqual({ ok: true });
  });

  it("refuses every archive that an extractor would read as holding files the inspection never saw", async () => {
    // Each of these passed before the checks were hardened; see the fixture
    // file for the extractor that writes the hidden file from each.
    for (const { finding, archive } of allDifferentials()) {
      const result = await inspectZip(archive);
      expect(result.ok, `${finding} should be refused`).toBe(false);
    }
    // And for the reason that matters, not by accident.
    expect(await refused(twoEndRecords())).toMatchObject({ code: "ZIP_CORRUPT", reason: expect.stringContaining("table of contents doesn't account for") });
    expect((await refused(twoZip64Records())).code).toBe("ZIP_CORRUPT");
    expect(await refused(folderByUnicodeField())).toMatchObject({ code: "ZIP_CORRUPT", reason: expect.stringContaining("a folder under one reading") });
    expect(await refused(localOnlyUnicodeName())).toMatchObject({ code: "ZIP_CORRUPT", entry: "readme.txt" });
    expect(await refused(bytesAfterDeflate())).toMatchObject({ code: "ZIP_CORRUPT", reason: expect.stringContaining("data after its end") });
    expect((await refused(unixModeFromOtherHost("link"))).code).toBe("ZIP_SYMLINK");
    expect((await refused(unixModeFromOtherHost("script"))).code).toBe("EXECUTABLE_CONTENT");
  });

  it("still accepts what ordinary archivers write: streamed entries, Java folders, ZIP64 local sizes, a comment", async () => {
    const archive = await ok(everydayShapes());
    expect(archive.entries.map((e) => e.name)).toEqual(["notes.txt", "photo.raw", "META-INF/", "META-INF/sheet.csv"]);
    expect(archive.fileCount).toBe(3);
  });

  it("refuses an absurdly long name at once, and reads long names in linear time", async () => {
    const started = Date.now();
    expect((await refused(longDottedName())).code).toBe("ZIP_UNSAFE_PATH");
    expect(Date.now() - started).toBeLessThan(1_000);
    const run = Date.now();
    expect(extensionsOf(".".repeat(200_000) + "x")).toEqual(["x"]);
    expect(extensionsOf(". ".repeat(400) + "notes.txt")).toEqual(["txt"]);
    expect(Date.now() - run).toBeLessThan(200);
  });

  it("blocks inbound files whose type runs code, whatever they contain", async () => {
    expect(await inboundAttachmentThreat("eicar.com", Buffer.from("anything"))).toMatchObject({ code: "DANGEROUS_FILE" });
    expect(await inboundAttachmentThreat("Invoice.EXE", Buffer.from("anything"))).toMatchObject({ code: "DANGEROUS_FILE" });
    expect(await inboundAttachmentThreat("bundle.zip", zipBomb())).toMatchObject({ code: "ZIP_BOMB" });
    expect(await inboundAttachmentThreat("report.pdf", Buffer.from("%PDF-1.7"))).toBeNull();
  });
});

// ── Through the API ────────────────────────────────────────────────────────

const binary = (res: NodeJS.ReadableStream, callback: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
};

async function draftFor(token: string, to: string[]) {
  const draft = await request(app)
    .post("/api/v1/mail/drafts")
    .set(authHeader(token))
    .send({ subject: `Archive ${uid()}`, textBody: "Files attached.", recipients: { to } })
    .expect(201);
  return draft.body.data.id as string;
}

const upload = (token: string, draftId: string, data: Buffer, filename: string, contentType = "application/zip") =>
  request(app).post(`/api/v1/mail/drafts/${draftId}/attachments`).set(authHeader(token)).attach("file", data, { filename, contentType });

describe("ZIP attachments through the API", () => {
  const archive = zip([
    { name: "plans/", data: Buffer.alloc(0) },
    { name: "plans/budget.csv", data: Buffer.from("item,cost\nservers,1200\n".repeat(200)), deflate: true },
    { name: "plans/notes.txt", data: Buffer.from("Ship it on Friday.") },
  ]);

  it("uploads a ZIP, lists it, and downloads exactly the bytes uploaded", async () => {
    const owner = await registerUser(app, { email: `zip-owner-${uid()}@zoiko.test` });
    const draftId = await draftFor(owner.accessToken, ["someone@example.test"]);
    // Windows browsers report ZIPs as x-zip-compressed; it is stored as what it is.
    const uploaded = await upload(owner.accessToken, draftId, archive, "Plans Q4.zip", "application/x-zip-compressed").expect(201);
    expect(uploaded.body.data).toMatchObject({ fileName: "Plans Q4.zip", contentType: "application/zip", sizeBytes: archive.length });

    const listing = await request(app)
      .get(`/api/v1/mail/${draftId}/attachments/${uploaded.body.data.id}/preview`)
      .set(authHeader(owner.accessToken))
      .expect(200);
    expect(listing.body.data).toMatchObject({ kind: "archive", fileCount: 2, encrypted: false, nestedArchives: 0, truncated: false });
    expect(listing.body.data.entries.map((e: { name: string }) => e.name)).toEqual(["plans/", "plans/budget.csv", "plans/notes.txt"]);

    const download = await request(app)
      .get(`/api/v1/mail/${draftId}/attachments/${uploaded.body.data.id}`)
      .set(authHeader(owner.accessToken))
      .buffer(true)
      .parse(binary as never)
      .expect(200);
    expect(download.headers["content-type"]).toBe("application/zip");
    expect(download.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''Plans%20Q4.zip");
    expect(Buffer.compare(download.body as Buffer, archive)).toBe(0);
  });

  it("refuses a harmful ZIP with the reason and the file that caused it, and stores nothing", async () => {
    const owner = await registerUser(app, { email: `zip-refuse-${uid()}@zoiko.test` });
    const draftId = await draftFor(owner.accessToken, ["someone@example.test"]);

    const hidden = await upload(owner.accessToken, draftId, zip([{ name: "docs/readme.pdf", data: windowsProgram() }]), "docs.zip").expect(422);
    expect(hidden.body.error).toMatchObject({
      code: "ATTACHMENT_BLOCKED",
      details: { fileName: "docs.zip", check: "EXECUTABLE_CONTENT", entry: "docs/readme.pdf" },
    });
    expect(hidden.body.error.message).toMatch(/docs\/readme\.pdf.*Windows program/);

    const cases: Array<[Buffer, string]> = [
      [zip([{ name: "setup.exe", data: Buffer.from("x") }]), "DANGEROUS_ENTRY"],
      [zip([{ name: "../../etc/passwd", data: Buffer.from("x") }]), "ZIP_UNSAFE_PATH"],
      [zipBomb(), "ZIP_BOMB"],
      [rawZip([{ name: "data.bin", data: deflateRawSync(Buffer.alloc(50 * 1024 * 1024)), method: 8, size: 1024 }]), "ZIP_BOMB"],
      [windowsProgram(), "EXECUTABLE_CONTENT"],
      [Buffer.from("not an archive at all"), "NOT_A_ZIP"],
    ];
    for (const [data, check] of cases) {
      const res = await upload(owner.accessToken, draftId, data, "bundle.zip").expect(422);
      expect(res.body.error.details.check).toBe(check);
    }
    // A program renamed to a document is refused the same way.
    const renamed = await upload(owner.accessToken, draftId, windowsProgram(), "report.pdf", "application/pdf").expect(422);
    expect(renamed.body.error.details.check).toBe("EXECUTABLE_CONTENT");
    // An empty file is refused rather than sent as nothing.
    const empty = await upload(owner.accessToken, draftId, Buffer.alloc(0), "empty.zip").expect(422);
    expect(empty.body.error).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(empty.body.error.message).toMatch(/empty/);

    const detail = await request(app).get(`/api/v1/mail/${draftId}`).set(authHeader(owner.accessToken)).expect(200);
    expect(detail.body.data.message.attachments).toEqual([]);
  });

  it("previews a ZIP still in the composer without storing it, and refuses a harmful one there too", async () => {
    const owner = await registerUser(app, { email: `zip-local-${uid()}@zoiko.test` });
    const listing = await request(app)
      .post("/api/v1/mail/attachments/preview")
      .set(authHeader(owner.accessToken))
      .attach("file", archive, { filename: "plans.zip", contentType: "application/zip" })
      .expect(200);
    expect(listing.body.data).toMatchObject({ kind: "archive", fileCount: 2 });

    const bad = await request(app)
      .post("/api/v1/mail/attachments/preview")
      .set(authHeader(owner.accessToken))
      .attach("file", zip([{ name: "inner.zip", data: zip([{ name: "x.bat", data: Buffer.from("x") }]) }]), { filename: "x.zip", contentType: "application/zip" })
      .expect(422);
    expect(bad.body.error.details).toMatchObject({ check: "DANGEROUS_ENTRY", entry: "inner.zip › x.bat" });
  });

  it("checks a ZIP stored before archives were checked when it is opened, and blocks a harmful one for good", async () => {
    const owner = await registerUser(app, { email: `zip-legacy-${uid()}@zoiko.test` });
    const draftId = await draftFor(owner.accessToken, ["someone@example.test"]);
    // Stored straight into the table, as an attachment from before this check existed.
    const harmful = zip([{ name: "payroll/setup.exe", data: Buffer.from("x") }]);
    const legacy = await prisma.messageAttachment.create({
      data: {
        tenantId: owner.tenantId,
        messageId: draftId,
        fileName: "payroll.zip",
        contentType: "application/zip",
        sizeBytes: harmful.length,
        storageKey: await attachmentStorage.save(harmful),
      },
    });
    expect(legacy.scanStatus).toBe("PENDING");

    const download = await request(app).get(`/api/v1/mail/${draftId}/attachments/${legacy.id}`).set(authHeader(owner.accessToken)).expect(403);
    expect(download.body.error.details).toMatchObject({ check: "DANGEROUS_ENTRY" });
    expect(await prisma.messageAttachment.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ scanStatus: "BLOCKED", threatCategory: "DANGEROUS_ENTRY" });
    // Blocked from now on, by the same rule as any blocked attachment.
    await request(app).get(`/api/v1/mail/${draftId}/attachments/${legacy.id}/preview`).set(authHeader(owner.accessToken)).expect(403);
    const detail = await request(app).get(`/api/v1/mail/${draftId}`).set(authHeader(owner.accessToken)).expect(200);
    expect(detail.body.data.message.attachments[0]).toMatchObject({ id: legacy.id, scanStatus: "BLOCKED", threatCategory: "DANGEROUS_ENTRY" });

    // A harmless one stored the same way still downloads, byte for byte.
    const fine = await prisma.messageAttachment.create({
      data: {
        tenantId: owner.tenantId,
        messageId: draftId,
        fileName: "plans.zip",
        contentType: "application/zip",
        sizeBytes: archive.length,
        storageKey: await attachmentStorage.save(archive),
      },
    });
    const served = await request(app)
      .get(`/api/v1/mail/${draftId}/attachments/${fine.id}`)
      .set(authHeader(owner.accessToken))
      .buffer(true)
      .parse(binary as never)
      .expect(200);
    expect(Buffer.compare(served.body as Buffer, archive)).toBe(0);
  });

  it("sends a ZIP to a colleague, who sees it listed and downloads it byte for byte", async () => {
    const owner = await registerUser(app, { email: `zip-sender-${uid()}@zoiko.test` });
    const member = await registerUser(app, { email: `zip-reader-${uid()}@zoiko.test` });
    await request(app).post("/api/v1/membership/members").set(authHeader(owner.accessToken)).send({ email: member.email, role: "MEMBER" }).expect(201);
    const memberToken = (await loginUser(app, member.email, member.password, owner.tenantId, member.mfaSecret)).accessToken as string;

    const draftId = await draftFor(owner.accessToken, [member.email]);
    await upload(owner.accessToken, draftId, archive, "plans.zip").expect(201);
    const sent = await request(app).post(`/api/v1/mail/drafts/${draftId}/send`).set(authHeader(owner.accessToken)).expect(200);
    expect(sent.body.data.status).toBe("SENT");

    const inbox = await request(app).get("/api/v1/mail?folder=INBOX").set(authHeader(memberToken)).expect(200);
    expect(inbox.body.data.items).toHaveLength(1);
    const messageId = inbox.body.data.items[0].messageId as string;
    const detail = await request(app).get(`/api/v1/mail/${messageId}`).set(authHeader(memberToken)).expect(200);
    const [attachment] = detail.body.data.message.attachments;
    expect(attachment).toMatchObject({ fileName: "plans.zip", contentType: "application/zip", sizeBytes: archive.length, scanStatus: "PENDING" });

    const listing = await request(app).get(`/api/v1/mail/${messageId}/attachments/${attachment.id}/preview`).set(authHeader(memberToken)).expect(200);
    expect(listing.body.data.kind).toBe("archive");
    const download = await request(app)
      .get(`/api/v1/mail/${messageId}/attachments/${attachment.id}`)
      .set(authHeader(memberToken))
      .buffer(true)
      .parse(binary as never)
      .expect(200);
    expect(Buffer.compare(download.body as Buffer, archive)).toBe(0);

    // Someone outside the conversation gets nothing.
    const outsider = await registerUser(app, { email: `zip-outsider-${uid()}@zoiko.test` });
    await request(app).get(`/api/v1/mail/${messageId}/attachments/${attachment.id}`).set(authHeader(outsider.accessToken)).expect(404);
  });
});

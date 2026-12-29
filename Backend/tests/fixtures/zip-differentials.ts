import { crc32, deflateRawSync } from "node:zlib";

/**
 * ZIP files built so that the attachment inspector and a real extractor see
 * different files: the "differential" archives found in review. Each was
 * accepted by the inspector before it was hardened, while the extractor
 * named beside it writes a file the inspector never looked at. The
 * inspector must now refuse every one.
 *
 * Nothing here runs: the "programs" are the first bytes of one, and the
 * scripts are a single harmless line.
 */

const bytes = (name: string | Buffer) => (typeof name === "string" ? Buffer.from(name, "utf8") : name);

/** The opening bytes of a Windows program: "MZ", and the "PE\0\0" signature it points at. */
export function programBytes(): Buffer {
  const pe = Buffer.alloc(256);
  pe.write("MZ", 0, "latin1");
  pe.writeUInt32LE(0x80, 0x3c);
  pe.write("PE\0\0", 0x80, "latin1");
  return pe;
}

/** A one-line VBScript: what a .vbs would run. */
export const SCRIPT = Buffer.from('MsgBox "hello"\r\n', "latin1");
const README = Buffer.from("Quarterly figures are in the attached sheet.\n", "utf8");

interface HeaderOptions {
  method?: number;
  /** Defaults to bit 11 (UTF-8 name). */
  flags?: number;
  crc?: number;
  compressedSize?: number;
  size?: number;
  extra?: Buffer;
  version?: number;
}

/** A local header followed by `data` (the bytes as stored). Sizes and CRC default to those of `data`. */
export function localEntry(name: string | Buffer, data: Buffer, options: HeaderOptions = {}): Buffer {
  const raw = bytes(name);
  const extra = options.extra ?? Buffer.alloc(0);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(options.version ?? 20, 4);
  header.writeUInt16LE(options.flags ?? 0x0800, 6);
  header.writeUInt16LE(options.method ?? 0, 8);
  header.writeUInt32LE(options.crc ?? crc32(data), 14);
  header.writeUInt32LE(options.compressedSize ?? data.length, 18);
  header.writeUInt32LE(options.size ?? data.length, 22);
  header.writeUInt16LE(raw.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, raw, extra, data]);
}

/** A central-directory header. Sizes and CRC default to those of `data`. */
export function centralEntry(
  name: string | Buffer,
  data: Buffer,
  options: HeaderOptions & { offset: number; host?: number; attributes?: number }
): Buffer {
  const raw = bytes(name);
  const extra = options.extra ?? Buffer.alloc(0);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(((options.host ?? 0) << 8) | 20, 4);
  header.writeUInt16LE(options.version ?? 20, 6);
  header.writeUInt16LE(options.flags ?? 0x0800, 8);
  header.writeUInt16LE(options.method ?? 0, 10);
  header.writeUInt32LE(options.crc ?? crc32(data), 16);
  header.writeUInt32LE(options.compressedSize ?? data.length, 20);
  header.writeUInt32LE(options.size ?? data.length, 24);
  header.writeUInt16LE(raw.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt32LE((options.attributes ?? 0) >>> 0, 38);
  header.writeUInt32LE(options.offset, 42);
  return Buffer.concat([header, raw, extra]);
}

/** An end record. `commentLength` may differ from the comment given (to run past the end of the file). */
export function endRecord(options: { count: number; size: number; offset: number; comment?: Buffer; commentLength?: number }): Buffer {
  const comment = options.comment ?? Buffer.alloc(0);
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(Math.min(options.count, 0xffff), 8);
  record.writeUInt16LE(Math.min(options.count, 0xffff), 10);
  record.writeUInt32LE(Math.min(options.size, 0xffffffff), 12);
  record.writeUInt32LE(Math.min(options.offset, 0xffffffff), 16);
  record.writeUInt16LE(options.commentLength ?? comment.length, 20);
  return Buffer.concat([record, comment]);
}

function zip64Record(count: number, size: number, offset: number): Buffer {
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(size), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  return record;
}

function zip64Locator(recordOffset: number): Buffer {
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(recordOffset), 8);
  locator.writeUInt32LE(1, 16);
  return locator;
}

/** The Info-ZIP Unicode path field (0x7075) naming `name`, valid for raw name `raw`. */
export function unicodeField(name: string, raw: string | Buffer): Buffer {
  const utf8 = Buffer.from(name, "utf8");
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + utf8.length, 2);
  field[4] = 1;
  field.writeUInt32LE(crc32(bytes(raw)), 5);
  return Buffer.concat([field, utf8]);
}

function descriptor(crc: number, compressedSize: number, size: number): Buffer {
  const record = Buffer.alloc(16);
  record.writeUInt32LE(0x08074b50, 0);
  record.writeUInt32LE(crc, 4);
  record.writeUInt32LE(compressedSize, 8);
  record.writeUInt32LE(size, 12);
  return record;
}

/**
 * zip-1. Two end records: the inspector took the last whose comment fits;
 * Python, Info-ZIP unzip and libarchive (Windows tar.exe) take the last
 * signature, whose directory lists evil.vbs.
 */
export function twoEndRecords(): Buffer {
  const first = localEntry("readme.txt", README);
  const directory = centralEntry("readme.txt", README, { offset: 0 });
  const hiddenAt = first.length + directory.length + 22;
  const hidden = localEntry("evil.vbs", SCRIPT);
  const realDirectory = Buffer.concat([centralEntry("readme.txt", README, { offset: 0 }), centralEntry("evil.vbs", SCRIPT, { offset: hiddenAt })]);
  const tail = Buffer.concat([hidden, realDirectory, endRecord({ count: 2, size: realDirectory.length, offset: hiddenAt + hidden.length, commentLength: 1 })]);
  return Buffer.concat([first, directory, endRecord({ count: 1, size: directory.length, offset: first.length, commentLength: tail.length }), tail]);
}

/** zip-1, second form: an empty archive's end record first, the real archive in its comment. */
export function emptyEndRecordFirst(): Buffer {
  const hidden = localEntry("evil.vbs", SCRIPT);
  const directory = centralEntry("evil.vbs", SCRIPT, { offset: 22 });
  const tail = Buffer.concat([hidden, directory, endRecord({ count: 1, size: directory.length, offset: 22 + hidden.length, commentLength: 1 })]);
  return Buffer.concat([endRecord({ count: 0, size: 0, offset: 0, commentLength: tail.length }), tail]);
}

/**
 * zip-2. A ZIP64 record the inspector ignored (the end record has no ZIP64
 * markers); Python and libarchive use it whenever its locator is there.
 */
export function ignoredZip64Record(): Buffer {
  const first = localEntry("readme.txt", README);
  const directory = centralEntry("readme.txt", README, { offset: 0 });
  const hiddenAt = first.length + directory.length;
  const hidden = localEntry("evil.vbs", SCRIPT);
  const realDirectory = Buffer.concat([centralEntry("readme.txt", README, { offset: 0 }), centralEntry("evil.vbs", SCRIPT, { offset: hiddenAt })]);
  const realAt = hiddenAt + hidden.length;
  const recordAt = realAt + realDirectory.length;
  return Buffer.concat([
    first, directory, hidden, realDirectory,
    zip64Record(2, realDirectory.length, realAt), zip64Locator(recordAt),
    endRecord({ count: 1, size: directory.length, offset: first.length }),
  ]);
}

/**
 * zip-2, second form: the locator points at one ZIP64 record, just after the
 * decoy directory (the inspector followed it), while Python reads the one
 * right before the locator, just after the real directory.
 */
export function twoZip64Records(): Buffer {
  const first = localEntry("readme.txt", README);
  const directory = centralEntry("readme.txt", README, { offset: 0 });
  const decoyAt = first.length + directory.length;
  const hiddenAt = decoyAt + 56;
  const hidden = localEntry("evil.vbs", SCRIPT);
  const realDirectory = Buffer.concat([centralEntry("readme.txt", README, { offset: 0 }), centralEntry("evil.vbs", SCRIPT, { offset: hiddenAt })]);
  const realAt = hiddenAt + hidden.length;
  const markers = Buffer.alloc(22);
  markers.writeUInt32LE(0x06054b50, 0);
  markers.writeUInt16LE(0xffff, 8);
  markers.writeUInt16LE(0xffff, 10);
  markers.writeUInt32LE(0xffffffff, 12);
  markers.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([
    first, directory, zip64Record(1, directory.length, first.length),
    hidden, realDirectory, zip64Record(2, realDirectory.length, realAt), zip64Locator(decoyAt),
    markers,
  ]);
}

/**
 * zip-3. A program whose raw name is evil.exe, with a Unicode field that
 * calls it a folder: the inspector skipped it as a folder; Python and
 * libarchive ignore that field and write evil.exe.
 */
export function folderByUnicodeField(): Buffer {
  const program = programBytes();
  const extra = unicodeField("docs/", "evil.exe");
  const entry = localEntry("evil.exe", program, { flags: 0, extra });
  const directory = centralEntry("evil.exe", program, { offset: 0, flags: 0, extra });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/**
 * zip-4. A Unicode name in the local header only: the inspector read the
 * directory's name; libarchive names the file from the local header.
 * `rawName` "docs/" makes it look like a folder as well.
 */
export function localOnlyUnicodeName(rawName = "readme.txt", unicodeName = "evil.vbs", data: Buffer = SCRIPT): Buffer {
  const entry = localEntry(rawName, data, { extra: unicodeField(unicodeName, rawName) });
  const directory = centralEntry(rawName, data, { offset: 0 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/** zip-5. A script whose name ends in "/." or "\.": extractors drop the dot segment and write evil.vbs. */
export function dotSegmentName(name: string): Buffer {
  const entry = localEntry(name, SCRIPT);
  const directory = centralEntry(name, SCRIPT, { offset: 0 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/** zip-6. One entry whose name is a long run of ". " — what made the old name check backtrack for seconds. */
export function longDottedName(repeats = 16_000): Buffer {
  const name = ". ".repeat(repeats) + "a.txt";
  const entry = localEntry(name, README);
  const directory = centralEntry(name, README, { offset: 0 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/**
 * zip-7. The local header's ZIP64 sizes say 45 bytes; the directory says the
 * file runs on over a whole hidden entry. Java's ZipInputStream (jar xf) and
 * libarchive's streaming reader stop at 45 bytes and extract evil.exe.
 */
export function localZip64Sizes(): Buffer {
  const hidden = localEntry("evil.exe", programBytes());
  const stored = Buffer.concat([README, hidden]);
  const zip64 = Buffer.alloc(20);
  zip64.writeUInt16LE(0x0001, 0);
  zip64.writeUInt16LE(16, 2);
  zip64.writeBigUInt64LE(BigInt(README.length), 4);
  zip64.writeBigUInt64LE(BigInt(README.length), 12);
  const entry = localEntry("readme.txt", stored, { version: 45, crc: crc32(README), compressedSize: 0xffffffff, size: 0xffffffff, extra: zip64 });
  const directory = centralEntry("readme.txt", stored, { offset: 0 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/**
 * zip-8. A deflated entry whose stored range runs on past the end of the
 * deflate stream: a data descriptor and a whole hidden entry. Node's inflate
 * ignores the rest; Java's ZipInputStream reads the descriptor, then the
 * hidden entry.
 */
export function bytesAfterDeflate(): Buffer {
  const deflated = deflateRawSync(README);
  const range = Buffer.concat([deflated, descriptor(crc32(README), deflated.length, README.length), localEntry("evil.vbs", SCRIPT)]);
  const flags = 0x0808;
  const entry = localEntry("readme.txt", range, { method: 8, flags, crc: 0, compressedSize: 0, size: 0 });
  const after = descriptor(crc32(README), range.length, README.length);
  const directory = centralEntry("readme.txt", range, { offset: 0, method: 8, flags, crc: crc32(README), size: README.length });
  return Buffer.concat([entry, after, directory, endRecord({ count: 1, size: directory.length, offset: entry.length + after.length })]);
}

/** zip-9. One stray byte, then an entry the directory doesn't list: libarchive's streaming reader scans past the byte to it. */
export function gapThenHiddenEntry(): Buffer {
  const first = localEntry("readme.txt", README);
  const hidden = localEntry("evil.vbs", SCRIPT);
  const directory = centralEntry("readme.txt", README, { offset: 0 });
  const at = first.length + 1 + hidden.length;
  return Buffer.concat([first, Buffer.from([0]), hidden, directory, endRecord({ count: 1, size: directory.length, offset: at })]);
}

/** zip-9, second form: an "empty" archive with a whole entry in front of its end record, which Java reads in order. */
export function entryBeforeEmptyDirectory(): Buffer {
  const hidden = localEntry("evil.vbs", SCRIPT);
  return Buffer.concat([hidden, endRecord({ count: 0, size: 0, offset: hidden.length })]);
}

/**
 * zip-10. A Unix link, or an executable script, declared as made on an Atari
 * (host 5): the inspector read Unix modes only for Unix and macOS hosts;
 * Info-ZIP's unzip applies them for Atari, VMS, BeOS and others.
 */
export function unixModeFromOtherHost(kind: "link" | "script"): Buffer {
  const data = kind === "link" ? Buffer.from("/home/user/.ssh") : Buffer.from("#!/bin/sh\necho hello\n");
  const name = kind === "link" ? "photos" : "build";
  const mode = kind === "link" ? 0o120777 : 0o100755;
  const entry = localEntry(name, data);
  const directory = centralEntry(name, data, { offset: 0, host: 5, attributes: mode * 0x10000 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/**
 * A stored entry with its sizes after the data, holding a fake descriptor:
 * libarchive's streaming reader stops at a descriptor signature followed by
 * the CRC of what it has read, and reads what follows as further files.
 */
export function storedWithFakeDescriptor(): Buffer {
  const hidden = localEntry("evil.vbs", SCRIPT);
  const fake = descriptor(crc32(README), README.length, README.length);
  const stored = Buffer.concat([README, fake, hidden]);
  const flags = 0x0808;
  const entry = localEntry("readme.txt", stored, { flags, crc: 0, compressedSize: 0, size: 0 });
  const after = descriptor(crc32(stored), stored.length, stored.length);
  const directory = centralEntry("readme.txt", stored, { offset: 0, flags });
  return Buffer.concat([entry, after, directory, endRecord({ count: 1, size: directory.length, offset: entry.length + after.length })]);
}

/** A "folder" entry that carries a program as its data. */
export function folderWithData(): Buffer {
  const program = programBytes();
  const entry = localEntry("docs/", program);
  const directory = centralEntry("docs/", program, { offset: 0 });
  return Buffer.concat([entry, directory, endRecord({ count: 1, size: directory.length, offset: entry.length })]);
}

/** Every differential archive, by finding, for one loop over them all. */
export function allDifferentials(): Array<{ finding: string; archive: Buffer }> {
  return [
    { finding: "zip-1 two end records", archive: twoEndRecords() },
    { finding: "zip-1 empty end record first", archive: emptyEndRecordFirst() },
    { finding: "zip-2 ignored ZIP64 record", archive: ignoredZip64Record() },
    { finding: "zip-2 two ZIP64 records", archive: twoZip64Records() },
    { finding: "zip-3 folder by Unicode field", archive: folderByUnicodeField() },
    { finding: "zip-4 local-only Unicode name", archive: localOnlyUnicodeName() },
    { finding: "zip-4 local-only Unicode name over a folder", archive: localOnlyUnicodeName("docs/", "evil.exe", programBytes()) },
    { finding: "zip-5 evil.vbs/.", archive: dotSegmentName("evil.vbs/.") },
    { finding: "zip-5 docs/evil.hta/./.", archive: dotSegmentName("docs/evil.hta/./.") },
    { finding: "zip-5 evil.vbs\\.", archive: dotSegmentName("evil.vbs\\.") },
    { finding: "zip-7 local ZIP64 sizes", archive: localZip64Sizes() },
    { finding: "zip-8 bytes after deflate", archive: bytesAfterDeflate() },
    { finding: "zip-9 gap then hidden entry", archive: gapThenHiddenEntry() },
    { finding: "zip-9 entry before empty directory", archive: entryBeforeEmptyDirectory() },
    { finding: "zip-10 link from another host", archive: unixModeFromOtherHost("link") },
    { finding: "zip-10 script from another host", archive: unixModeFromOtherHost("script") },
    { finding: "stored entry with a fake descriptor", archive: storedWithFakeDescriptor() },
    { finding: "folder with data", archive: folderWithData() },
  ];
}

/**
 * Shapes ordinary archivers write, which the hardened checks must still
 * accept: a deflated entry streamed with a signed descriptor (Python, .NET,
 * JSZip), a stored one with an unsigned descriptor (Go), a folder deflated to
 * the two-byte empty stream (Java's jar), ZIP64 sizes in a local header that
 * agree with the directory, and an archive comment.
 */
export function everydayShapes(): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const add = (local: Buffer, central: Buffer, trailer: Buffer = Buffer.alloc(0)) => {
    parts.push(local, trailer);
    centrals.push(central);
    offset += local.length + trailer.length;
  };

  const notes = Buffer.from("Meeting notes\n".repeat(40));
  const deflated = deflateRawSync(notes);
  const streamed = 0x0808;
  add(
    localEntry("notes.txt", deflated, { method: 8, flags: streamed, crc: 0, compressedSize: 0, size: 0 }),
    centralEntry("notes.txt", deflated, { offset, method: 8, flags: streamed, crc: crc32(notes), size: notes.length }),
    descriptor(crc32(notes), deflated.length, notes.length)
  );

  const photo = Buffer.alloc(3000, 7);
  const unsigned = Buffer.alloc(12);
  unsigned.writeUInt32LE(crc32(photo), 0);
  unsigned.writeUInt32LE(photo.length, 4);
  unsigned.writeUInt32LE(photo.length, 8);
  add(
    localEntry("photo.raw", photo, { flags: streamed, crc: 0, compressedSize: 0, size: 0 }),
    centralEntry("photo.raw", photo, { offset, flags: streamed }),
    unsigned
  );

  const emptyStream = Buffer.from([0x03, 0x00]);
  add(
    localEntry("META-INF/", emptyStream, { method: 8, crc: 0, size: 0 }),
    centralEntry("META-INF/", emptyStream, { offset, method: 8, crc: 0, size: 0 })
  );

  const sheet = Buffer.from("a,b\n1,2\n");
  const zip64 = Buffer.alloc(20);
  zip64.writeUInt16LE(0x0001, 0);
  zip64.writeUInt16LE(16, 2);
  zip64.writeBigUInt64LE(BigInt(sheet.length), 4);
  zip64.writeBigUInt64LE(BigInt(sheet.length), 12);
  add(
    localEntry("META-INF/sheet.csv", sheet, { version: 45, compressedSize: 0xffffffff, size: 0xffffffff, extra: zip64 }),
    centralEntry("META-INF/sheet.csv", sheet, { offset })
  );

  const directory = Buffer.concat(centrals);
  return Buffer.concat([...parts, directory, endRecord({ count: centrals.length, size: directory.length, offset, comment: Buffer.from("Packed by hand") })]);
}

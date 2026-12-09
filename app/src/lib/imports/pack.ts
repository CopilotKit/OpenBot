/**
 * SEVERAL FILES, ONE IMPORT.
 *
 * Some exports come in several files that only make sense together: a large Claude export is
 * several zips (a conversation in one names its project in another), and a Grok Bot too big for
 * one file writes several JSON documents of the same Bot. Files added together are therefore one
 * import: they are put in one zip, stored as they are (no compression: zips are compressed already,
 * and nothing is gained recompressing), and that zip is uploaded like any single export. The server
 * opens the zips inside it too (server/src/imports/upload.ts), so an importer sees every file of
 * every part at once.
 *
 * The zip is never built in memory. It is a Blob of the headers around the person's own files,
 * which the browser reads from disk only as each part is sent. The one pass over the files is the
 * CRC-32 each zip entry carries. ZIP64 records are written where a size or an offset needs them, so
 * exports past 4 GB pack the same way (APPNOTE.TXT, sections 4.3.9 to 4.3.16 and 4.5.3).
 *
 * The same files always pack to the same bytes (sorted by name, a fixed date), so adding them again
 * after a stopped upload finds the import it started and carries on.
 *
 * No imports: the server's tests read this file too, to pack exactly as the browser does.
 */

/** CRC-32 (IEEE 802.3), as a zip entry carries it. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crcStep(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let index = 0; index < bytes.length; index += 1)
    c = (CRC_TABLE[(c ^ bytes[index]) & 0xff] ?? 0) ^ (c >>> 8);
  return c;
}

/** A file's CRC-32, read once, a chunk at a time; `onBytes` hears each chunk's length. */
async function crcOf(
  file: Blob,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<number> {
  const reader = file.stream().getReader();
  let crc = 0xffffffff;
  for (;;) {
    if (signal?.aborted) {
      await reader.cancel();
      throw signal.reason;
    }
    const { done, value } = await reader.read();
    if (done) break;
    crc = crcStep(crc, value);
    onBytes(value.byteLength);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The most a zip's 32-bit size or offset holds; at or past it, ZIP64 says the value. */
const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
/** 1980-01-01, the earliest DOS date: the same every time, so the same files pack the same. */
const DOS_DATE = 0x21;
/** Bit 11: the names are UTF-8. */
const UTF8_NAMES = 0x0800;

/** Unique entry names, in a fixed order: "notes.json", "notes (2).json". */
function entryNames(files: readonly File[]): { file: File; name: string }[] {
  const sorted = [...files].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.size - b.size,
  );
  const taken = new Set<string>();
  return sorted.map((file) => {
    const base = file.name.replaceAll("\\", "/").split("/").pop() || "file";
    let name = base;
    for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) {
      const dot = base.lastIndexOf(".");
      name =
        dot > 0
          ? `${base.slice(0, dot)} (${copy})${base.slice(dot)}`
          : `${base} (${copy})`;
    }
    taken.add(name.toLowerCase());
    return { file, name };
  });
}

/**
 * The import's name for files added together, the way the person picked them: the first file's
 * name and how many more ("part-1.zip and 1 more file"). It names the import on its screen, and
 * picking the same files again finds it to carry on, so it is never the name of the zip they are
 * packed into: that is a file the person never had. Kept to the API's 255 characters.
 */
export function packedName(files: readonly File[]): string {
  const [first] = entryNames(files);
  const more = files.length - 1;
  const tail = ` and ${more} more ${more === 1 ? "file" : "files"}`;
  const name = first?.name ?? "export";
  return name.length + tail.length <= 255
    ? `${name}${tail}`
    : `${name.slice(0, 254 - tail.length)}…${tail}`;
}

/**
 * The files as one stored zip, ready to upload as a single export. `onProgress` hears how much of
 * them has been read for their checksums. One file is returned as it is.
 */
export async function packFiles(
  files: readonly File[],
  options: {
    onProgress?: (readBytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<File> {
  const [only] = files;
  if (files.length === 1 && only) return only;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let read = 0;
  options.onProgress?.(0, total);

  const encoder = new TextEncoder();
  const pieces: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const { file, name } of entryNames(files)) {
    const crc = await crcOf(
      file,
      (bytes) => {
        read += bytes;
        options.onProgress?.(read, total);
      },
      options.signal,
    );
    const nameBytes = encoder.encode(name);
    const size = file.size;
    const bigSize = size >= MAX_32;
    const bigOffset = offset >= MAX_32;
    const needs = bigSize || bigOffset ? 45 : 20;

    // The local header: its sizes in a ZIP64 field when they don't fit in 32 bits.
    const localExtra = bigSize ? 20 : 0;
    const local = new DataView(
      new ArrayBuffer(30 + nameBytes.length + localExtra),
    );
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, needs, true);
    local.setUint16(6, UTF8_NAMES, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, 0, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bigSize ? MAX_32 : size, true);
    local.setUint32(22, bigSize ? MAX_32 : size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, localExtra, true);
    new Uint8Array(local.buffer).set(nameBytes, 30);
    if (bigSize) {
      const at = 30 + nameBytes.length;
      local.setUint16(at, 0x0001, true);
      local.setUint16(at + 2, 16, true);
      local.setBigUint64(at + 4, BigInt(size), true);
      local.setBigUint64(at + 12, BigInt(size), true);
    }
    pieces.push(new Uint8Array(local.buffer), file);

    // Its central directory entry: what doesn't fit, in order, in a ZIP64 field.
    const fields = [
      ...(bigSize ? [size, size] : []),
      ...(bigOffset ? [offset] : []),
    ];
    const centralExtra = fields.length > 0 ? 4 + fields.length * 8 : 0;
    const entry = new DataView(
      new ArrayBuffer(46 + nameBytes.length + centralExtra),
    );
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 45, true);
    entry.setUint16(6, needs, true);
    entry.setUint16(8, UTF8_NAMES, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, 0, true);
    entry.setUint16(14, DOS_DATE, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, bigSize ? MAX_32 : size, true);
    entry.setUint32(24, bigSize ? MAX_32 : size, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint16(30, centralExtra, true);
    entry.setUint32(42, bigOffset ? MAX_32 : offset, true);
    new Uint8Array(entry.buffer).set(nameBytes, 46);
    if (centralExtra > 0) {
      const at = 46 + nameBytes.length;
      entry.setUint16(at, 0x0001, true);
      entry.setUint16(at + 2, fields.length * 8, true);
      for (const [index, value] of fields.entries())
        entry.setBigUint64(at + 4 + index * 8, BigInt(value), true);
    }
    central.push(new Uint8Array(entry.buffer));
    offset += local.byteLength + size;
  }

  const directoryOffset = offset;
  const directorySize = central.reduce((sum, entry) => sum + entry.length, 0);
  const count = central.length;
  pieces.push(...central);
  const big =
    directoryOffset >= MAX_32 || directorySize >= MAX_32 || count >= MAX_16;
  if (big) {
    // The ZIP64 end of central directory record, and the locator that points to it.
    const record = new DataView(new ArrayBuffer(56 + 20));
    record.setUint32(0, 0x06064b50, true);
    record.setBigUint64(4, BigInt(44), true);
    record.setUint16(12, 45, true);
    record.setUint16(14, 45, true);
    record.setBigUint64(24, BigInt(count), true);
    record.setBigUint64(32, BigInt(count), true);
    record.setBigUint64(40, BigInt(directorySize), true);
    record.setBigUint64(48, BigInt(directoryOffset), true);
    record.setUint32(56, 0x07064b50, true);
    record.setBigUint64(64, BigInt(directoryOffset + directorySize), true);
    record.setUint32(72, 1, true);
    pieces.push(new Uint8Array(record.buffer));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, big ? MAX_16 : count, true);
  end.setUint16(10, big ? MAX_16 : count, true);
  end.setUint32(12, big ? MAX_32 : directorySize, true);
  end.setUint32(16, big ? MAX_32 : directoryOffset, true);
  pieces.push(new Uint8Array(end.buffer));

  return new File(pieces, packedName(files), { type: "application/zip" });
}

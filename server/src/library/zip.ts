// SPDX-License-Identifier: AGPL-3.0-only
// A small ZIP reader for untrusted uploads (LIB-6). It reads the central directory only, refuses what an
// EPUB never needs (links, absolute or escaping paths, encryption, ZIP64, multi-disk archives), and holds
// every entry to the archive limits before and while it inflates: the entry count, the total uncompressed
// size, and each entry's compression ratio. Inflation is capped with zlib's `maxOutputLength`, so a lying
// header cannot make an entry larger than declared.
import { inflateRawSync } from "node:zlib";

export interface ArchiveLimits {
  /** Most entries an archive may hold. */
  maxEntries: number;
  /** Most bytes all entries may inflate to, together. */
  maxTotalBytes: number;
  /** Largest uncompressed-to-compressed ratio for one entry (only checked above 1 MiB). */
  maxRatio: number;
}

export class ArchiveError extends Error {
  readonly reason: "invalid" | "limits" | "unsafe-path" | "encrypted";

  constructor(reason: ArchiveError["reason"], message: string) {
    super(message);
    this.name = "ArchiveError";
    this.reason = reason;
  }
}

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const RATIO_FLOOR = 1024 * 1024;

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** A path inside an archive: forward slashes, no empty, `.` or `..` segments, not absolute. */
export function safeEntryName(name: string): boolean {
  if (name.length === 0 || name.length > 1024) return false;
  if (name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[a-z]:/i.test(name)) return false;
  const parts = name.replace(/\/$/, "").split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..");
}

export class ZipReader {
  private readonly buf: Buffer;
  private readonly entries = new Map<string, Entry>();
  private readonly limits: ArchiveLimits;
  private inflated = 0;

  constructor(bytes: Uint8Array, limits: ArchiveLimits) {
    this.buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.limits = limits;
    this.readDirectory();
  }

  get names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** The entry's declared size when unpacked, without unpacking it. */
  size(name: string): number | undefined {
    return this.entries.get(name)?.size;
  }

  /** The entry's bytes, or undefined if there is no such entry. */
  read(name: string): Buffer | undefined {
    const e = this.entries.get(name);
    if (!e) return undefined;
    const b = this.buf;
    if (e.localOffset + 30 > b.length || b.readUInt32LE(e.localOffset) !== LOC) {
      throw new ArchiveError("invalid", `the archive entry ${name} has no local header`);
    }
    const start = e.localOffset + 30 + b.readUInt16LE(e.localOffset + 26) + b.readUInt16LE(e.localOffset + 28);
    const end = start + e.compressedSize;
    if (end > b.length) throw new ArchiveError("invalid", `the archive entry ${name} is truncated`);
    if (this.inflated + e.size > this.limits.maxTotalBytes) {
      throw new ArchiveError("limits", "the archive is larger than the upload limits allow when unpacked");
    }
    const raw = b.subarray(start, end);
    let out: Buffer;
    if (e.method === 0) {
      out = Buffer.from(raw);
    } else {
      try {
        out = inflateRawSync(raw, { maxOutputLength: Math.max(e.size, 1) });
      } catch (err) {
        const tooBig = (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
        throw new ArchiveError(
          tooBig ? "limits" : "invalid",
          tooBig ? `the archive entry ${name} is larger than it says` : `the archive entry ${name} is corrupt`,
        );
      }
    }
    if (out.length !== e.size) throw new ArchiveError("invalid", `the archive entry ${name} has the wrong size`);
    this.inflated += out.length;
    return out;
  }

  readText(name: string): string | undefined {
    const b = this.read(name);
    return b === undefined ? undefined : new TextDecoder("utf-8").decode(b);
  }

  private readDirectory(): void {
    const b = this.buf;
    // The end-of-central-directory record is in the last 64 KiB + 22 bytes.
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
      if (b.readUInt32LE(i) === EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ArchiveError("invalid", "the file is not a readable ZIP archive");
    if (b.readUInt16LE(eocd + 4) !== 0 || b.readUInt16LE(eocd + 6) !== 0) {
      throw new ArchiveError("invalid", "multi-part archives are not supported");
    }
    const count = b.readUInt16LE(eocd + 10);
    const cdSize = b.readUInt32LE(eocd + 12);
    const cdOffset = b.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff)
      throw new ArchiveError("invalid", "ZIP64 archives are not supported");
    if (count > this.limits.maxEntries) {
      throw new ArchiveError(
        "limits",
        `the archive has ${count} entries, more than the limit of ${this.limits.maxEntries}`,
      );
    }
    if (cdOffset + cdSize > eocd) throw new ArchiveError("invalid", "the archive directory is corrupt");
    let p = cdOffset;
    let declaredTotal = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > b.length || b.readUInt32LE(p) !== CEN)
        throw new ArchiveError("invalid", "the archive directory is corrupt");
      const versionMadeBy = b.readUInt16LE(p + 4);
      const flags = b.readUInt16LE(p + 8);
      const method = b.readUInt16LE(p + 10);
      const compressedSize = b.readUInt32LE(p + 20);
      const size = b.readUInt32LE(p + 24);
      const nameLen = b.readUInt16LE(p + 28);
      const extraLen = b.readUInt16LE(p + 30);
      const commentLen = b.readUInt16LE(p + 32);
      const externalAttrs = b.readUInt32LE(p + 38);
      const localOffset = b.readUInt32LE(p + 42);
      const name = b.toString("utf8", p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;

      if (flags & 0x1) throw new ArchiveError("encrypted", "the archive is encrypted");
      if (!safeEntryName(name)) throw new ArchiveError("unsafe-path", "the archive has an entry with an unsafe path");
      // Unix-made entries carry the file mode in the high 16 bits: refuse symbolic links.
      const madeOnUnix = versionMadeBy >> 8 === 3;
      if (madeOnUnix && ((externalAttrs >>> 16) & 0o170000) === 0o120000) {
        throw new ArchiveError("unsafe-path", "the archive contains a link");
      }
      if (name.endsWith("/")) continue;
      if (method !== 0 && method !== 8)
        throw new ArchiveError("invalid", `the archive uses compression method ${method}`);
      if (method === 0 && compressedSize !== size)
        throw new ArchiveError("invalid", `the archive entry ${name} is corrupt`);
      if (size > RATIO_FLOOR && size / Math.max(compressedSize, 1) > this.limits.maxRatio) {
        throw new ArchiveError("limits", `the archive entry ${name} expands too far to be safe`);
      }
      declaredTotal += size;
      if (declaredTotal > this.limits.maxTotalBytes) {
        throw new ArchiveError("limits", "the archive is larger than the upload limits allow when unpacked");
      }
      if (this.entries.has(name)) throw new ArchiveError("invalid", `the archive has two entries named ${name}`);
      this.entries.set(name, { name, method, compressedSize, size, localOffset });
    }
  }
}

// SPDX-License-Identifier: AGPL-3.0-only
// A small ZIP writer: zips the bundled sample books (exploded EPUBs) for import, and lets tests build
// hand-made (and hostile) archives. Never used on uploads, which are only read (zip.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipEntryInput {
  name: string;
  data: Buffer | string;
  /** Store without compression (EPUB's `mimetype` must be stored). */
  store?: boolean;
  /** Unix mode in the external attributes (for link tests). */
  mode?: number;
  /** Lie about the uncompressed size (for bomb tests). */
  declaredSize?: number;
  /** Set the encryption flag. */
  encrypted?: boolean;
}

export function zip(entries: ZipEntryInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = typeof e.data === "string" ? Buffer.from(e.data, "utf8") : e.data;
    const name = Buffer.from(e.name, "utf8");
    const store = e.store === true;
    const body = store ? data : deflateRawSync(data);
    const crc = crc32(data);
    const size = e.declaredSize ?? data.length;
    const flags = (e.encrypted ? 1 : 0) | 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.mode !== undefined ? (3 << 8) | 20 : 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(e.mode !== undefined ? (e.mode << 16) >>> 0 : 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Zip an exploded EPUB directory (`mimetype` first and stored), in a stable order. */
export function zipEpubDirectory(dir: string): Buffer {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(path.relative(dir, p).split(path.sep).join("/"));
    }
  };
  walk(dir);
  const ordered = ["mimetype", ...files.filter((f) => f !== "mimetype")];
  return zip(ordered.map((f) => ({ name: f, data: readFileSync(path.join(dir, f)), store: f === "mimetype" })));
}

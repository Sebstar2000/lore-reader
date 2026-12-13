// SPDX-License-Identifier: AGPL-3.0-only
// A ZIP writer for tests: zips exploded fixture EPUBs and builds hand-made (and hostile) archives.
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

export interface TestChapter {
  id: string;
  title: string;
  /** The body's inner XHTML. */
  body: string;
  bodyType?: string;
  linear?: boolean;
  /** Leave out of the table of contents. */
  untitled?: boolean;
}

/** A small EPUB 3 built from chapters, with a nav document. */
export function buildEpub(opts: {
  title?: string;
  identifier?: string;
  language?: string;
  chapters: TestChapter[];
  extra?: ZipEntryInput[];
  manifestExtra?: string;
  /** EPUB 2 guide references: [type, chapter id]. */
  guide?: [string, string][];
}): Buffer {
  const lang = opts.language ?? "en";
  const items = opts.chapters
    .map((c) => `<item id="${c.id}" href="${c.id}.xhtml" media-type="application/xhtml+xml"/>`)
    .join("");
  const spine = opts.chapters
    .map((c) => `<itemref idref="${c.id}"${c.linear === false ? ' linear="no"' : ""}/>`)
    .join("");
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${opts.identifier ?? "urn:lore-test:book"}</dc:identifier>
<dc:title>${opts.title ?? "A Test Book"}</dc:title><dc:language>${lang}</dc:language>
</metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${items}${opts.manifestExtra ?? ""}</manifest>
<spine>${spine}</spine>${
    opts.guide
      ? `<guide>${opts.guide.map(([type, id]) => `<reference type="${type}" href="${id}.xhtml" title="${type}"/>`).join("")}</guide>`
      : ""
  }</package>`;
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>${opts.chapters
    .filter((c) => !c.untitled)
    .map((c) => `<li><a href="${c.id}.xhtml">${c.title}</a></li>`)
    .join("")}</ol></nav></body></html>`;
  const doc = (c: TestChapter): string => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}"><head><title>${c.title}</title></head>
<body${c.bodyType ? ` epub:type="${c.bodyType}"` : ""}>${c.body}</body></html>`;
  return zip([
    { name: "mimetype", data: "application/epub+zip", store: true },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    { name: "OEBPS/content.opf", data: opf },
    { name: "OEBPS/nav.xhtml", data: nav },
    ...opts.chapters.map((c) => ({ name: `OEBPS/${c.id}.xhtml`, data: doc(c) })),
    ...(opts.extra ?? []),
  ]);
}

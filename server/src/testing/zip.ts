// SPDX-License-Identifier: AGPL-3.0-only
// Test archives: the ZIP writer (library/zip-write.ts) and hand-made EPUBs.
import { zip, type ZipEntryInput } from "../library/zip-write.ts";

export { zip, zipEpubDirectory, type ZipEntryInput } from "../library/zip-write.ts";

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
  /** More OPF metadata elements (creators, subjects, series, cover meta...). */
  metadataExtra?: string;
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
<package xmlns="http://www.idpf.org/2007/opf" xmlns:opf="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${opts.identifier ?? "urn:lore-test:book"}</dc:identifier>
<dc:title>${opts.title ?? "A Test Book"}</dc:title><dc:language>${lang}</dc:language>${opts.metadataExtra ?? ""}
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

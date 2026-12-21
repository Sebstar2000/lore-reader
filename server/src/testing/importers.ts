// SPDX-License-Identifier: AGPL-3.0-only
// Importer test helpers: a fake source that never touches the network, serving a small catalogue and
// fixture books wrapped the way the source's generated EPUBs are (header, licence footer, generated cover
// and cover page, generator marks, source identifiers). The wrapping text here is a short stand-in written
// for the tests, not the source's licence.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { PNG } from "pngjs";
import type { Transport } from "../importers/http.ts";
import { fixturesDir } from "./library.ts";
import { zip } from "./zip.ts";

export const testCatalogUrl = "https://catalogue.test/pg_catalog.csv.gz";
export const testMirrorUrl = "https://mirror.test/";

/** Catalogue rows: two fixture books, a non-text entry, and an invented work marked as copyrighted. */
export const catalogCsv = [
  "Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves",
  '575,Text,1996-06-01,"The Essays or Counsels, Civil and Moral",en,"Bacon, Francis, 1561-1626","English essays -- Early modern, 1500-1700",PR,"Category: Essays"',
  '16950,Text,2005-10-29,"Goblin Market, The Prince\'s Progress, and Other Poems",en,"Rossetti, Christina Georgina, 1830-1894",Poetry,PR,"Category: Poetry"',
  '20000,Sound,2006-01-01,A Recording,en,"Reader, A.",,,',
  '43,Text,1992-10-01,"The Strange Case of Dr. Jekyll and Mr. Hyde",en,"Stevenson, Robert Louis, 1850-1894",Fiction,PR,"Category: Novels"',
  '99999,Text,2020-01-01,"A Synthetic Work Shared ""By Permission""",en,"Example, Invented",Testing,,',
].join("\n");

function files(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(path.relative(dir, p).split(path.sep).join("/"), readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

/**
 * A fixture book wrapped as the source publishes it. `rights` is the package's rights statement;
 * `mention` puts a reference to the source inside the book's own text (which cannot be stripped).
 */
export function sourceShapedEpub(
  fixtureId: string,
  sourceId: string,
  opts: { rights?: string; mention?: boolean; subject?: string; isbn?: string } = {},
): Buffer {
  const f = files(path.join(fixturesDir, "books", fixtureId, "epub"));
  const opfPath = [...f.keys()].find((k) => k.endsWith(".opf"))!;
  const dir = path.posix.dirname(opfPath);
  const at = (rel: string): string => (dir === "." ? rel : `${dir}/${rel}`);
  let opf = f.get(opfPath)!.toString("utf8");
  const firstRef = /<itemref idref="([^"]+)"/.exec(opf)![1]!;
  const firstHref = new RegExp(`<item href="([^"]+)" id="${firstRef}"`).exec(opf)![1]!;
  opf = opf
    .replace(
      /<dc:identifier id="uid">[^<]*<\/dc:identifier>/,
      `<dc:identifier id="uid">http://www.gutenberg.org/${sourceId}</dc:identifier>`,
    )
    .replace(/<dc:rights>[^<]*<\/dc:rights>/, `<dc:rights>${opts.rights ?? "Public domain in the USA."}</dc:rights>`)
    .replace(
      "</metadata>",
      `${opts.isbn ? `<dc:identifier>urn:isbn:${opts.isbn}</dc:identifier>\n` : ""}${opts.subject ? `<dc:subject>${opts.subject}</dc:subject>\n` : ""}<dc:source>https://www.gutenberg.org/files/${sourceId}/</dc:source>\n<meta name="cover" content="cover-img"/>\n</metadata>`,
    )
    .replace(
      "</manifest>",
      `<!--Chunk from Project Gutenberg-->\n<item href="cover.png" id="cover-img" media-type="image/png" properties="cover-image"/>\n` +
        `<item href="pg-footer.xhtml" id="pg-footer" media-type="application/xhtml+xml"/>\n` +
        `<item href="wrap0000.xhtml" id="coverpage-wrapper" media-type="application/xhtml+xml" properties="svg"/>\n</manifest>`,
    )
    .replace(/<spine([^>]*)>/, `<spine$1>\n<itemref idref="coverpage-wrapper"/>`)
    .replace("</spine>", `<itemref idref="pg-footer"/>\n</spine>`);
  f.set(opfPath, Buffer.from(opf));
  let first = f.get(at(firstHref))!.toString("utf8");
  first = first
    .replace("</head>", `<meta name="generator" content="Ebookmaker by Project Gutenberg"/>\n</head>`)
    .replace(
      /<body([^>]*)>/,
      `<body$1><header class="pg-boilerplate" id="pg-header" lang="en"><h2>The Project Gutenberg eBook of a test book</h2>` +
        `<div>A short stand-in for the source's licence notice. See www.gutenberg.org.</div>` +
        `<div id="pg-machine-header"><p><strong>Release date</strong>: June 1, 1996 [eBook #${sourceId}]<br/>Most recently updated: October 14, 2013</p>` +
        `<p><strong>Language</strong>: English</p><p><strong>Credits</strong>: Produced by volunteers</p></div>` +
        `<div id="pg-start-separator"><span>*** START OF THE PROJECT GUTENBERG EBOOK ***</span></div></header>` +
        (opts.mention ? `<p>A printer's note: this edition was set after the press of Gutenberg.</p>` : ""),
    );
  f.set(at(firstHref), Buffer.from(first));
  f.set(
    at("pg-footer.xhtml"),
    Buffer.from(
      `<?xml version='1.0' encoding='utf-8'?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>THE FULL PROJECT GUTENBERG LICENSE</title></head>` +
        `<body><footer class="pg-boilerplate" id="pg-footer" lang="en"><div id="pg-end-separator"><span>*** END OF THE PROJECT GUTENBERG EBOOK ***</span></div>` +
        `<div>A short stand-in for the full Project Gutenberg License.</div></footer></body></html>`,
    ),
  );
  f.set(
    at("wrap0000.xhtml"),
    Buffer.from(
      `<?xml version='1.0' encoding='utf-8'?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>"Cover"</title></head>` +
        `<body><div><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 4 6"><image width="4" height="6" xlink:href="cover.png"/></svg></div></body></html>`,
    ),
  );
  f.set(at("cover.png"), PNG.sync.write(new PNG({ width: 4, height: 6 })));
  const navPath = [...f.keys()].find((k) => k.endsWith("toc.xhtml"));
  if (navPath) {
    f.set(
      navPath,
      Buffer.from(
        f
          .get(navPath)!
          .toString("utf8")
          .replace(
            /<\/ol>\s*<\/nav>/,
            `<li>\n<a href="pg-footer.xhtml#pg-footer-heading">THE FULL PROJECT GUTENBERG LICENSE</a>\n</li>\n</ol>\n</nav>`,
          ),
      ),
    );
  }
  const names = ["mimetype", ...[...f.keys()].filter((n) => n !== "mimetype")];
  return zip(names.map((n) => ({ name: n, data: f.get(n)!, store: n === "mimetype" })));
}

export interface RecordExtras {
  creators?: string[];
  translators?: string[];
  summary?: string;
  subjects?: string[];
  language?: string;
}

/** Catalogue record (RDF) with a rights statement, and optionally the metadata the source's record carries. */
export function catalogRecord(sourceId: string, rights: string, extra: RecordExtras = {}): string {
  const agent = (tag: string, name: string): string =>
    `<${tag}><pgterms:agent><pgterms:name>${name}</pgterms:name></pgterms:agent></${tag}>\n`;
  const body = [
    ...(extra.creators ?? []).map((n) => agent("dcterms:creator", n)),
    ...(extra.translators ?? []).map((n) => agent("marcrel:trl", n)),
    extra.summary ? `<pgterms:marc520>${extra.summary}</pgterms:marc520>\n` : "",
    extra.language
      ? `<dcterms:language><rdf:Description><rdf:value>${extra.language}</rdf:value></rdf:Description></dcterms:language>\n`
      : "",
    ...(extra.subjects ?? []).map(
      (x) =>
        `<dcterms:subject><rdf:Description><dcam:memberOf rdf:resource="http://purl.org/dc/terms/LCSH"/><rdf:value>${x}</rdf:value></rdf:Description></dcterms:subject>\n`,
    ),
  ].join("");
  return `<?xml version="1.0"?>\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:pgterms="http://www.gutenberg.org/2009/pgterms/" xmlns:marcrel="http://id.loc.gov/vocabulary/relators/" xmlns:dcam="http://purl.org/dc/dcam/">\n<pgterms:ebook rdf:about="ebooks/${sourceId}">\n<dcterms:rights>${rights}</dcterms:rights>\n${body}</pgterms:ebook>\n</rdf:RDF>\n`;
}

export interface FakeSource {
  transport: Transport;
  /** Every request, in order, with its headers. */
  requests: { url: string; headers: Record<string, string> }[];
  /** URL to response body; a missing URL answers 404. */
  routes: Map<string, Buffer>;
}

/** A fake source: the catalogue, and the two fixture books on the mirror; the invented work is copyrighted. */
export function fakeSource(): FakeSource {
  const routes = new Map<string, Buffer>();
  routes.set(testCatalogUrl, gzipSync(Buffer.from(catalogCsv)));
  const book = (
    id: string,
    fixture: string,
    rights = "Public domain in the USA.",
    mention = false,
    subject?: string,
    extra: RecordExtras = {},
  ): void => {
    routes.set(`${testMirrorUrl}cache/epub/${id}/pg${id}.rdf`, Buffer.from(catalogRecord(id, rights, extra)));
    routes.set(
      `${testMirrorUrl}cache/epub/${id}/pg${id}-images-3.epub`,
      sourceShapedEpub(fixture, id, { rights, mention, ...(subject ? { subject } : {}) }),
    );
  };
  // The record names the author as the catalogue writes names and has a summary and a subject heading
  // the file lacks (both invented for the test).
  book("575", "bacon-essays", "Public domain in the USA.", false, undefined, {
    creators: ["Bacon, Francis"],
    summary: "A test summary of a book of short essays. (This is an automatically generated summary.)",
    subjects: ["Test subject heading"],
    language: "en",
  });
  book("43", "stevenson-jekyll-hyde", "Public domain in the USA.", false, "Horror tales; Fiction");
  book("16950", "rossetti-goblin-market", "Public domain in the USA.", true);
  book("99999", "bacon-essays", "Copyrighted. Read the copyright notice inside this book for details.");
  const requests: FakeSource["requests"] = [];
  const transport: Transport = (url, init) => {
    requests.push({ url, headers: init.headers });
    const body = routes.get(url);
    return Promise.resolve(body ? { status: 200, body } : { status: 404, body: Buffer.alloc(0) });
  };
  return { transport, requests, routes };
}

export const importerEnv = {
  LORE_IMPORTERS__GUTENBERG_CATALOG_URL: testCatalogUrl,
  LORE_IMPORTERS__GUTENBERG_MIRROR_URL: testMirrorUrl,
};

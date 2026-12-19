// SPDX-License-Identifier: AGPL-3.0-only
// The Project Gutenberg adapter (LIB-57). Checked against the source's terms on 2026-12-13:
//
// - Its robot policy (gutenberg.org/policy/robot_access.html) allows automated access only through its
//   offline catalogue files and mirrors, never by crawling the website. So the catalogue comes from the
//   offline CSV feed (cache/epub/feeds/pg_catalog.csv.gz; the catalogue data is public domain), and each
//   book and its catalogue record come from an official mirror (the default is the source's own high-speed
//   mirror, which carries the generated EPUB files), one request at a time, two seconds apart, as the
//   policy's own example waits.
// - Works marked as copyrighted and distributed by permission are excluded: a book is fetched only when
//   its catalogue record says "Public domain in the USA.", and is refused again if the file's own package
//   metadata says otherwise. Anything else, including no statement, is refused.
// - The licence lets anyone use a text freely once the licence and every reference to the trademark are
//   removed; gutenberg-strip.ts removes them completely or not at all (LIB-55).
import { gunzipSync } from "node:zlib";
import { type CatalogEntry, type FetchedBook, type ImporterAdapter, ImporterRefusal } from "./adapter.ts";
import { csvRows } from "./csv.ts";
import { parseGutenbergRecord } from "./gutenberg-record.ts";
import { stripGutenbergEpub } from "./gutenberg-strip.ts";
import { type SourceClient, SourceError } from "./http.ts";
import type { ArchiveLimits } from "../library/zip.ts";

export const PUBLIC_DOMAIN_US = "Public domain in the USA.";

const CATALOG_MAX_BYTES = 64 * 1024 * 1024;
const CATALOG_MAX_UNPACKED = 512 * 1024 * 1024;
const RECORD_MAX_BYTES = 4 * 1024 * 1024;

function isPublicDomainUs(statement: string | null | undefined): boolean {
  return (statement ?? "").trim().replace(/\.$/, "") === PUBLIC_DOMAIN_US.replace(/\.$/, "");
}

/** Parse the offline catalogue CSV: text entries only. */
export function parseGutenbergCatalog(csv: string): CatalogEntry[] {
  const rows = csvRows(csv);
  const header = rows.next().value;
  if (!header) return [];
  const col = (name: string): number => header.indexOf(name);
  const c = {
    id: col("Text#"),
    type: col("Type"),
    issued: col("Issued"),
    title: col("Title"),
    language: col("Language"),
    authors: col("Authors"),
    subjects: col("Subjects"),
  };
  if (c.id < 0 || c.title < 0) throw new SourceError("the catalogue file has no Text# and Title columns");
  const one = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
  const out: CatalogEntry[] = [];
  for (const r of rows) {
    const id = one(r[c.id]);
    if (!/^\d+$/.test(id)) continue;
    if (c.type >= 0 && one(r[c.type]) !== "Text") continue;
    out.push({
      id,
      title: one(r[c.title]),
      authors: one(r[c.authors]),
      language: one(r[c.language]),
      issued: one(r[c.issued]),
      subjects: one(r[c.subjects]),
    });
  }
  return out;
}

export interface GutenbergOptions {
  catalogUrl: string;
  mirrorUrl: string;
  /** Largest book file accepted: the upload limit. */
  maxBookBytes: () => number;
  archiveLimits: () => ArchiveLimits;
}

export function gutenbergAdapter(o: GutenbergOptions): ImporterAdapter {
  const mirror = o.mirrorUrl.endsWith("/") ? o.mirrorUrl : `${o.mirrorUrl}/`;
  return {
    id: "gutenberg",
    displayName: "Project Gutenberg",
    terms: {
      url: "https://www.gutenberg.org/policy/robot_access.html",
      checked: "2026-12-13",
      summary:
        "Automated access only through the offline catalogue and official mirrors; works marked as copyrighted are excluded; the licence and trademark are removed completely or the file is kept unchanged.",
    },
    access: "catalogue-dump",
    minRequestIntervalMs: 2000,
    boilerplate:
      "The source's header, licence footer, generated cover, generator marks and identifiers are removed when that leaves no reference to the source; otherwise the file is kept unchanged with its licence.",
    rightsNote: "Public domain in the US; check your country.",

    async readCatalog(client: SourceClient): Promise<CatalogEntry[]> {
      let bytes = await client.get(o.catalogUrl, CATALOG_MAX_BYTES);
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        try {
          bytes = gunzipSync(bytes, { maxOutputLength: CATALOG_MAX_UNPACKED });
        } catch (e) {
          throw new SourceError(`the catalogue file could not be unpacked: ${(e as Error).message}`);
        }
      }
      return parseGutenbergCatalog(bytes.toString("utf8"));
    },

    async fetchBook(client: SourceClient, id: string): Promise<FetchedBook> {
      if (!/^\d{1,7}$/.test(id)) throw new ImporterRefusal("importer.not-found", "No such book in the catalogue.");
      const base = `${mirror}cache/epub/${id}/`;
      let record: string;
      try {
        record = (await client.get(`${base}pg${id}.rdf`, RECORD_MAX_BYTES, true)).toString("utf8");
      } catch (e) {
        if (e instanceof SourceError && e.status === 404)
          throw new ImporterRefusal("importer.not-found", "The mirror has no such book.");
        throw e;
      }
      const statement = /<dcterms:rights>([^<]*)<\/dcterms:rights>/.exec(record)?.[1];
      if (!isPublicDomainUs(statement)) {
        throw new ImporterRefusal(
          "importer.excluded",
          "The source does not mark this book as public domain in the US (it may be copyrighted and distributed by permission), so it is not imported.",
        );
      }
      const sourceUrl = `${base}pg${id}-images-3.epub`;
      let file: Buffer;
      try {
        file = await client.get(sourceUrl, o.maxBookBytes(), true);
      } catch (e) {
        if (e instanceof SourceError && e.status === 404)
          throw new ImporterRefusal("importer.not-found", "The mirror has no EPUB file for this book.");
        throw e;
      }
      let stripped;
      try {
        stripped = stripGutenbergEpub(file, id, o.archiveLimits());
      } catch (e) {
        throw new SourceError(`the book file could not be read: ${(e as Error).message}`);
      }
      if (!isPublicDomainUs(stripped.rights)) {
        throw new ImporterRefusal(
          "importer.excluded",
          "The book file does not state that it is public domain in the US, so it is not imported.",
        );
      }
      const modified = /<dcterms:modified>([^<]*)<\/dcterms:modified>/.exec(record)?.[1];
      const metadata = parseGutenbergRecord(record);
      return {
        bytes: stripped.bytes,
        fileName: `gutenberg-${id}.epub`,
        // The source's id first (the source identity, LD1), then any ISBN the file declared (LIB-28a).
        identifiers: [{ scheme: "gutenberg", value: id }, ...stripped.isbns.map((v) => ({ scheme: "isbn", value: v }))],
        ...(metadata ? { metadata } : {}),
        provenance: {
          sourceUrl,
          edition:
            stripped.edition ?? `eBook #${id}${modified ? `, catalogue record of ${modified.slice(0, 10)}` : ""}`,
          treatment: stripped.treatment,
          removed: stripped.removed,
        },
      };
    },
  };
}

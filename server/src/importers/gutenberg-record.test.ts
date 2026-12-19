// SPDX-License-Identifier: AGPL-3.0-only
// Metadata from a Project Gutenberg catalogue record (checkpoint finding: imports missed what the
// source's page shows). Names below are invented.
import { describe, expect, it } from "vitest";
import { catalogRecord } from "../testing/importers.ts";
import type { BookMetadata, Provenance } from "../library/metadata.ts";
import { mergeSourceMetadata } from "../library/imports.ts";
import type { SourceMetadata } from "./adapter.ts";
import { parseGutenbergRecord, readingName } from "./gutenberg-record.ts";

describe("Gutenberg catalogue records", { tags: ["unit"] }, () => {
  it("writes catalogue names in reading order", () => {
    expect(readingName("Doe, Jane")).toBe("Jane Doe");
    expect(readingName("Doe, John, Jr.")).toBe("John Doe, Jr.");
    expect(readingName("Example, Anna, graf")).toBe("Anna Example");
    expect(readingName("Example, A. B. (Anna Beth)")).toBe("A. B. Example");
    expect(readingName("Quintus Example, Emperor of Nowhere")).toBe("Quintus Example, Emperor of Nowhere");
    expect(readingName("Example, Saint")).toBe("Example, Saint");
    expect(readingName("Anonymous")).toBe("Anonymous");
  });

  it("reads contributors with roles, the summary, subject headings and language", () => {
    const rdf = catalogRecord("1", "Public domain in the USA.", {
      creators: ["Doe, Jane", "Doe, Jane"],
      translators: ["Roe, Richard"],
      summary: "An invented summary. (This is an automatically generated summary.)",
      subjects: ["Invented subject", "Invented subject"],
      language: "fr",
    });
    expect(parseGutenbergRecord(rdf)).toEqual({
      contributors: [
        { name: "Jane Doe", role: "author", sortName: "Doe, Jane" },
        { name: "Richard Roe", role: "translator", sortName: "Roe, Richard" },
      ],
      description: "An invented summary. (This is an automatically generated summary.)",
      subjects: ["Invented subject"],
      language: "fr",
    });
  });

  it("returns nothing usable from a record with no ebook", () => {
    expect(parseGutenbergRecord("<rdf:RDF/>")).toBeNull();
    expect(parseGutenbergRecord(catalogRecord("2", "Public domain in the USA."))).toEqual({
      contributors: [],
      description: null,
      subjects: [],
      language: null,
    });
  });
});

describe("merging a catalogue record over the file's metadata", { tags: ["unit"] }, () => {
  const file = (contributors: BookMetadata["contributors"]): { meta: BookMetadata; provenance: Provenance } => ({
    meta: {
      title: "An invented book",
      subtitle: null,
      sortTitle: "An invented book",
      contributors,
      language: "en",
      description: "The file's own description.",
      publisher: null,
      originalPublished: null,
      editionDate: null,
      editionNote: null,
      subjects: ["Invented subject"],
      series: null,
      identifiers: [],
      workId: null,
    },
    provenance: { contributors: { kind: "source" } },
  });
  const record = (contributors: SourceMetadata["contributors"]): SourceMetadata => ({
    contributors,
    description: "A summary.",
    subjects: ["invented subject", "Another heading"],
    language: "fr",
  });
  const author = { name: "Jane Doe", role: "author" as const, sortName: "Doe, Jane" };

  it("an author-only record corrects the author's name and keeps the file's translator", () => {
    const md = file([
      { name: "graf Jane Doe", role: "author", sortName: "Doe, Jane, graf" },
      { name: "Richard Roe", role: "translator" },
    ]);
    const out = mergeSourceMetadata(md, record([{ ...author, sortName: "Doe, Jane, graf" }]));
    expect(out.meta.contributors).toEqual([
      { name: "Jane Doe", role: "author", sortName: "Doe, Jane, graf" },
      { name: "Richard Roe", role: "translator" },
    ]);
    // The file's description, subjects (case-insensitively) and language stand; new headings are added.
    expect(out.meta.description).toBe("The file's own description.");
    expect(out.meta.subjects).toEqual(["Invented subject", "Another heading"]);
    expect(out.meta.language).toBe("en");
  });

  it("an editor-only record adds the editor and keeps the file's author", () => {
    const md = file([{ name: "Jane Doe", role: "author" }]);
    const out = mergeSourceMetadata(md, record([{ name: "Sam Poe", role: "editor", sortName: "Poe, Sam" }]));
    expect(out.meta.contributors).toEqual([
      { name: "Jane Doe", role: "author" },
      { name: "Sam Poe", role: "editor", sortName: "Poe, Sam" },
    ]);
  });

  it("matches a person only within the same role", () => {
    const md = file([{ name: "Jane Doe", role: "translator" }]);
    const out = mergeSourceMetadata(md, record([author]));
    expect(out.meta.contributors).toEqual([{ name: "Jane Doe", role: "translator" }, author]);
  });

  it("fills an empty file", () => {
    const md = file([]);
    md.meta.description = null;
    md.meta.language = null;
    const out = mergeSourceMetadata(md, record([author]));
    expect(out.meta).toMatchObject({ contributors: [author], description: "A summary.", language: "fr" });
    expect(out.provenance).toMatchObject({
      contributors: { kind: "importer" },
      description: { kind: "importer" },
      language: { kind: "importer" },
    });
  });
});

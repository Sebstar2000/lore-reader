// SPDX-License-Identifier: AGPL-3.0-only
// Metadata from a Project Gutenberg catalogue record (checkpoint finding: imports missed what the
// source's page shows). Names below are invented.
import { describe, expect, it } from "vitest";
import { catalogRecord } from "../testing/importers.ts";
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

// SPDX-License-Identifier: AGPL-3.0-only
// The importer adapter interface (LIB §6.6, D10). An adapter describes one public-domain source and how
// it may be accessed, reads the source's offline catalogue, and fetches one book as a file plus its
// provenance. Everything else (the catalogue cache and its search, rate limiting, caching, jobs, the
// import pipeline and the rights label) is shared, so adding a source is one file.
//
// A source is added only where its terms allow automated access, checked against its current terms when
// the adapter is written, and only when the owner asks for it (LIB-57, D25).
import type { SourceClient } from "./http.ts";
import type { ContributorRole } from "../library/types.ts";

/** Metadata from the source's catalogue record, merged over the file's own (see ImportOptions.preset). */
export interface SourceMetadata {
  /** Replaces the file's contributors when not empty. */
  contributors: { name: string; role: ContributorRole; sortName: string }[];
  /** Used when the file has no description. */
  description: string | null;
  /** Added after the file's own subjects. */
  subjects: string[];
  /** Used when the file names no language. */
  language: string | null;
}

/** One catalogue entry, as cached and searched. */
export interface CatalogEntry {
  /** The source's own id for the book. */
  id: string;
  title: string;
  /** Contributor names as the source writes them, joined with "; ". */
  authors: string;
  /** Language codes, joined with "; ". */
  language: string;
  /** The source's release date for its edition, ISO 8601. */
  issued: string;
  subjects: string;
}

export interface FetchedBook {
  bytes: Buffer;
  fileName: string;
  /** Identifiers recorded on the book in place of the ones in the file (LIB-28a). */
  identifiers: { scheme: string; value: string }[];
  /** What the source's catalogue record says about the book, if it has one. */
  metadata?: SourceMetadata;
  /** Provenance (LIB-55). */
  provenance: {
    sourceUrl: string;
    edition: string;
    treatment: "stripped" | "unchanged";
    removed: string[];
  };
}

/** A refusal from the source's own rules: the job fails with this code and message. */
export class ImporterRefusal extends Error {
  readonly code: "importer.excluded" | "importer.not-found" | "importer.unavailable";

  constructor(code: ImporterRefusal["code"], message: string) {
    super(message);
    this.name = "ImporterRefusal";
    this.code = code;
  }
}

export interface ImporterAdapter {
  id: string;
  displayName: string;
  /** The source's terms and robot policy that this adapter follows. */
  terms: { url: string; checked: string; summary: string };
  /** How the adapter reaches the source: never page crawling (LIB-53). */
  access: "catalogue-dump" | "bulk-file" | "feed";
  /** Fewest milliseconds between two requests to the source (LIB-54). */
  minRequestIntervalMs: number;
  /** What the adapter strips and why (LIB-55). */
  boilerplate: string;
  /** The rights note written on every book from this source (LIB-56). */
  rightsNote: string;
  /** Download and parse the whole offline catalogue. */
  readCatalog(client: SourceClient): Promise<CatalogEntry[]>;
  /** Fetch one book. Throws ImporterRefusal when the source's rules exclude it. */
  fetchBook(client: SourceClient, id: string): Promise<FetchedBook>;
}

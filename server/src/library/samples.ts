// SPDX-License-Identifier: AGPL-3.0-only
// Bundled sample books (WEB-9, SRV-16): public-domain fixtures shipped in the image so a new instance
// can be read within minutes with no book of its own and no AI. Importing one runs the normal pipeline
// and confirms it automatically, with the public-domain rights label and its provenance (LIB-34).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ProblemError } from "../http/problem.ts";
import type { ImportService } from "./imports.ts";
import { zipEpubDirectory } from "./zip-write.ts";

/** The fixtures directory: next to `server/` in the repository and in the image. */
export const fixturesDir = path.resolve(import.meta.dirname, "../../../fixtures");

/** Samples offered at setup. Each must be in the image (Dockerfile) and in fixtures/manifest.json. */
export const SAMPLE_IDS = ["stevenson-jekyll-hyde"] as const;

interface ManifestEntry {
  id: string;
  title: string;
  contributors: { name: string; role: string }[];
  firstPublished: number;
  source: string;
  sourceId: string;
}

export interface SampleBook {
  id: string;
  title: string;
  authors: string[];
  firstPublished: number;
}

function manifest(dir: string): ManifestEntry[] {
  const file = path.join(dir, "manifest.json");
  if (!existsSync(file)) return [];
  const m = JSON.parse(readFileSync(file, "utf8")) as { books?: ManifestEntry[] } | ManifestEntry[];
  return Array.isArray(m) ? m : (m.books ?? []);
}

export class SampleBooks {
  private readonly dir: string;
  private readonly imports: ImportService;

  constructor(imports: ImportService, dir = fixturesDir) {
    this.imports = imports;
    this.dir = dir;
  }

  private entries(): ManifestEntry[] {
    return manifest(this.dir).filter(
      (e) => (SAMPLE_IDS as readonly string[]).includes(e.id) && existsSync(path.join(this.dir, "books", e.id, "epub")),
    );
  }

  list(): SampleBook[] {
    return this.entries().map((e) => ({
      id: e.id,
      title: e.title,
      authors: e.contributors.filter((c) => c.role === "author").map((c) => c.name),
      firstPublished: e.firstPublished,
    }));
  }

  /** Import a sample into the library and confirm it. A second import finds the first (`import.duplicate`). */
  async import(id: unknown, userId: string): Promise<{ bookId: string }> {
    const e = this.entries().find((x) => x.id === id);
    if (!e) throw new ProblemError(404, "sample.not-found", "No such sample book");
    const bytes = zipEpubDirectory(path.join(this.dir, "books", e.id, "epub"));
    const staged = await this.imports.receive(
      (async function* () {
        yield bytes;
      })(),
    );
    const rec = await this.imports.start({
      staged,
      userId,
      role: "admin",
      fileName: `${e.id}.epub`,
      options: {
        visibility: "library",
        allowDuplicate: false,
        // A bundled book's structure is known, so nothing is asked (or paid) for it.
        aiCheck: false,
        preset: {
          rights: {
            label: "public-domain",
            source: `${e.source} (bundled sample)`,
            sourceId: e.sourceId,
            note: `First published ${e.firstPublished}. Public domain in the US; check your country.`,
          },
        },
      },
    });
    await this.imports.idle();
    const ready = this.imports.get(rec.id, userId);
    if (ready.status !== "awaiting-confirmation" || !ready.report) {
      throw new ProblemError(500, "sample.failed", "The sample book could not be imported", ready.error?.message ?? "");
    }
    const done = await this.imports.confirm(rec.id, userId, ready.report.revision);
    return { bookId: done.result!.bookId };
  }
}

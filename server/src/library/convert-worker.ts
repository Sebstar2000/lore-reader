// SPDX-License-Identifier: AGPL-3.0-only
// Converts one staged upload in a worker thread, so a hostile or huge file cannot stall the server: the
// worker has its own memory limit and is terminated at the conversion timeout. It reads the staged
// source and writes the RawBook (raw.json) and sanitised assets next to it; it touches nothing else.
//
// It also runs the work the server's own thread will repeat for this book (building the canonical text,
// proposing a profile, cutting passages). A book that makes any of it slow is refused here, where only
// the import waits, instead of holding up every reader at preflight, confirmation or indexing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { buildPassages } from "../search/passages.ts";
import { buildCanonical } from "./build.ts";
import { ConversionError, type ConvertLimits, convertEpub } from "./epub.ts";
import { convertTxt } from "./txt.ts";
import { detectStructure, proposeProfile } from "./profiles.ts";
import { emptyChoices, type RawBook, type SourceFormat } from "./types.ts";

export interface ConvertJob {
  dir: string;
  format: SourceFormat;
  fileName: string;
  limits: ConvertLimits;
}

/** Longest the server's own thread may be held by one step of a book's preparation. */
const MAX_PREPARE_MS = 30_000;

/** Prepare the book as the server will, and refuse it when that takes too long. */
export function rehearse(raw: RawBook, maxMs = MAX_PREPARE_MS): void {
  const started = performance.now();
  const built = buildCanonical({ raw, choices: emptyChoices(), sourceIdentity: "rehearsal" });
  proposeProfile(raw, detectStructure(raw));
  const blocks = new Map(built.sections.map((s) => [s.id, [] as typeof built.blocks]));
  for (const b of built.blocks) blocks.get(b.sectionId)!.push(b);
  buildPassages(
    {
      sections: built.sections.map((s) => ({ id: s.id, counts: s.counts, title: s.title ?? null })),
      units: built.units.map((u) => ({ id: u.id, label: u.label ?? null })),
    },
    (id) => blocks.get(id)!,
  );
  if (performance.now() - started > maxMs)
    throw new ConversionError("conversion-timeout", "The book is too complex for the server to prepare.");
}

export type ConvertResult = { ok: true } | { ok: false; code: string; message: string };

export function convertStaged(job: ConvertJob): ConvertResult {
  try {
    const bytes = readFileSync(path.join(job.dir, "source"));
    if (job.format === "epub") {
      const { book, assets, cover } = convertEpub(bytes, job.limits);
      let unpacked = 0;
      for (const data of assets.values()) unpacked += data.length;
      // Images are re-encoded, which can make them larger than the archive's own limit allowed for.
      if (unpacked > job.limits.maxTotalBytes)
        throw new ConversionError("archive-limits", "The book's images are larger than the upload limits allow.");
      rehearse(book);
      mkdirSync(path.join(job.dir, "assets"), { recursive: true });
      for (const [id, data] of assets) {
        if (!/^[0-9a-f]{32}$/.test(id)) continue;
        writeFileSync(path.join(job.dir, "assets", id), data);
      }
      if (cover) {
        mkdirSync(path.join(job.dir, "covers"), { recursive: true });
        for (const c of cover) writeFileSync(path.join(job.dir, "covers", `${c.size}.jpg`), c.data);
      }
      writeFileSync(path.join(job.dir, "raw.json"), JSON.stringify(book));
    } else {
      const book = convertTxt(bytes, job.fileName);
      rehearse(book);
      writeFileSync(path.join(job.dir, "raw.json"), JSON.stringify(book));
    }
    return { ok: true };
  } catch (e) {
    if (e instanceof ConversionError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, code: "conversion-failed", message: "The book could not be converted." };
  }
}

if (parentPort && workerData && (workerData as { loreConvert?: boolean }).loreConvert) {
  parentPort.postMessage(convertStaged((workerData as { job: ConvertJob }).job));
}

// SPDX-License-Identifier: AGPL-3.0-only
// Converts one staged upload in a worker thread, so a hostile or huge file cannot stall the server: the
// worker has its own memory limit and is terminated at the conversion timeout. It reads the staged
// source and writes the RawBook (raw.json) and sanitised assets next to it; it touches nothing else.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { ConversionError, type ConvertLimits, convertEpub } from "./epub.ts";
import { convertTxt } from "./txt.ts";
import type { SourceFormat } from "./types.ts";

export interface ConvertJob {
  dir: string;
  format: SourceFormat;
  fileName: string;
  limits: ConvertLimits;
}

export type ConvertResult = { ok: true } | { ok: false; code: string; message: string };

export function convertStaged(job: ConvertJob): ConvertResult {
  try {
    const bytes = readFileSync(path.join(job.dir, "source"));
    if (job.format === "epub") {
      const { book, assets, cover } = convertEpub(bytes, job.limits);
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
      writeFileSync(path.join(job.dir, "raw.json"), JSON.stringify(convertTxt(bytes, job.fileName)));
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

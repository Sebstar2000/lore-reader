// SPDX-License-Identifier: AGPL-3.0-only
// The Import API (LIB §6.1): upload, conversion, preflight, confirmation, cancellation, re-import and
// reconversion, and expiry of unconfirmed imports.
//
// An upload is streamed to a staging directory under <data>/imports/<id>/ while it is hashed and held to
// the size limit, sniffed (format, DRM, duplicates) and then converted in a worker thread, one at a time
// (RL4). Nothing is visible until confirmation, which writes the source file and assets once, then the
// book, content version and canonical text in one transaction (LIB-25, RL6). A re-import takes a backup
// first and switches the current content version with compare-and-swap (LIB-43).
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { accessibleBookSql, canAccess } from "../access/books.ts";
import { libraryShelfId, personalShelfId } from "../accounts/users.ts";
import type { BackupService } from "../backups/service.ts";
import type { Config } from "../config/load.ts";
import { transaction } from "../db/database.ts";
import { type Clock, type Ids, uuid7 } from "../determinism.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { Logger } from "../log/logger.ts";
import {
  buildCanonical,
  type CanonicalBook,
  InvalidChoiceError,
  type PreviousSections,
  splitSections,
} from "./build.ts";
import type { ConvertJob, ConvertResult } from "./convert-worker.ts";
import { checkDrm, ConversionError, looksLikeEpub, openEpub } from "./epub.ts";
import { type Anchor, type AnchorStatus, buildRemapTable, remapAnchors, type RemapTable } from "./remap.ts";
import { wordCount } from "./roles.ts";
import type { CanonicalText } from "./text.ts";
import { looksLikeText } from "./txt.ts";
import { emptyChoices, type PreflightChoices, type RawBook, type SourceFormat } from "./types.ts";
import { isZip } from "./zip.ts";

export type ImportStatus =
  "received" | "converting" | "awaiting-confirmation" | "confirmed" | "failed" | "cancelled" | "expired";

export interface ImportOptions {
  visibility: "library" | "private";
  allowDuplicate: boolean;
}

/** Library events (LIB §2). Consumers arrive with later milestones. */
export interface LibraryEventMap {
  "book.ready": [{ bookId: string; contentVersion: string }];
  "book.contentVersionChanged": [{ bookId: string; from: string; to: string }];
}

export class LibraryEvents extends EventEmitter<LibraryEventMap> {}

/**
 * Sources of anchors on a book, for the re-import preview's predicted outcomes (LIB-42): each returns
 * the anchors made against a content version, from every user (counts only are shown). The areas that
 * own anchors register theirs (annotations at M09, notebook cards at M24).
 */
export const anchorSources: ((db: DatabaseSync, bookId: string, version: string) => Anchor[])[] = [];

export interface ImportRecordView {
  id: string;
  kind: "upload" | "reconvert";
  status: ImportStatus;
  fileName: string;
  format: SourceFormat;
  size: number;
  targetBookId: string | null;
  createdAt: string;
  expiresAt: string;
  error: { code: string; message: string } | null;
  report: PreflightReport | null;
  result: { bookId: string; contentVersion: string } | null;
}

export interface PreflightReport {
  revision: number;
  source: {
    format: SourceFormat;
    fileName: string;
    size: number;
    sha256: string;
    converter: { id: string; version: string };
    duplicates: string[];
  };
  metadata: { title: string | null; language: string | null; identifiers: { scheme: string; value: string }[] };
  sections: {
    key: string;
    ordinal: number;
    title: string | null;
    level: number;
    proposedRole: string;
    confidence: number;
    reason: string;
    role: string;
    words: number;
    blocks: number;
    preselectedExclusion: string | null;
    excluded: boolean;
    mergeWithPrevious: boolean;
    /** For a section split off at a heading, that heading's block key (remove it from `splits` to undo). */
    splitAt: string | null;
    /** Headings inside the section where it can be split. */
    splitPoints: { blockKey: string; text: string }[];
  }[];
  structure: { units: number; note: string };
  txt: RawBook["txt"] | null;
  warnings: RawBook["warnings"];
  contentVersion: string;
  stats: CanonicalBook["stats"];
  reimport: {
    fromVersion: string;
    sections: RemapTable["summary"]["sections"];
    blocks: RemapTable["summary"]["blocks"];
    anchors: Record<AnchorStatus, number>;
  } | null;
}

interface ImportRow {
  id: string;
  requested_by: string;
  kind: "upload" | "reconvert";
  target_book_id: string | null;
  file_name: string;
  format: SourceFormat;
  source_hash: string;
  size: number;
  status: ImportStatus;
  error_code: string | null;
  error_message: string | null;
  report: string | null;
  report_revision: number;
  choices: string;
  options: string;
  result_book_id: string | null;
  result_content_version: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface ImportServiceDeps {
  db: DatabaseSync;
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  backups: BackupService;
  text: CanonicalText;
  events: LibraryEvents;
  /** Overrides the configured conversion timeout (tests). */
  conversionTimeoutMs?: number;
}

const ACTIVE: ImportStatus[] = ["received", "converting", "awaiting-confirmation"];

const importNotFound = (): ProblemError => new ProblemError(404, "import.not-found", "Import not found");

function refused(status: number, code: string, title: string, detail: string): ProblemError {
  return new ProblemError(status, code, title, detail);
}

export class ImportService {
  private readonly d: ImportServiceDeps;
  private queue: Promise<void> = Promise.resolve();
  private confirmQueue: Promise<unknown> = Promise.resolve();
  private readonly running = new Set<Worker>();
  private closed = false;

  constructor(d: ImportServiceDeps) {
    this.d = d;
  }

  get stagingRoot(): string {
    return path.join(this.d.config.paths.data, "imports");
  }

  private dir(id: string): string {
    return path.join(this.stagingRoot, id);
  }

  /** Re-queue conversions interrupted by a restart (RL4: resumable). */
  resume(): void {
    const rows = this.d.db
      .prepare(`SELECT id FROM imports WHERE status IN ('received', 'converting') ORDER BY created_at`)
      .all() as {
      id: string;
    }[];
    for (const r of rows) this.enqueue(r.id);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const w of this.running) await w.terminate();
    await this.queue.catch(() => undefined);
    await this.confirmQueue;
  }

  /** Wait until every queued conversion has finished (tests and shutdown). */
  idle(): Promise<void> {
    return this.queue;
  }

  // ---- Start ----

  /** Stream an upload into a new staging directory, hashing it and holding it to the size limit. */
  async receive(body: AsyncIterable<Buffer | Uint8Array>): Promise<{ id: string; size: number; sha256: string }> {
    const now = this.d.clock.now();
    const id = uuid7(this.d.ids, now);
    const dir = this.dir(id);
    await mkdir(dir, { recursive: true });
    const hash = createHash("sha256");
    const limit = this.d.config.library.maxUploadBytes;
    let size = 0;
    const out = createWriteStream(path.join(dir, "source"));
    try {
      for await (const chunk of body) {
        size += chunk.length;
        if (size > limit) throw problems.bodyTooLarge(limit);
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    } catch (e) {
      out.destroy();
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
    if (size === 0) {
      await rm(dir, { recursive: true, force: true });
      throw problems.validation([{ path: "body", code: "empty" }], "The upload is empty.");
    }
    return { id, size, sha256: hash.digest("hex") };
  }

  /** startImport for a received upload. Refusals remove the staged file. */
  async start(opts: {
    staged: { id: string; size: number; sha256: string };
    userId: string;
    role: "admin" | "member" | "supervised";
    fileName: string;
    targetBookId?: string;
    options: ImportOptions;
  }): Promise<ImportRecordView> {
    const { staged } = opts;
    try {
      // A supervised reader's uploads need a guardian's permission, which arrives with M27 (LIB-37, E3).
      if (opts.role === "supervised") {
        throw refused(403, "import.forbidden", "Not allowed", "Supervised readers cannot add books yet.");
      }
      if (opts.targetBookId !== undefined) this.checkCanReimport(opts.targetBookId, opts.userId, opts.role);
      const bytes = await readFile(path.join(this.dir(staged.id), "source"));
      const format = this.sniff(bytes, opts.fileName);
      if (!opts.options.allowDuplicate) {
        const dupes = this.duplicates(staged.sha256, opts.userId).filter((b) => b !== opts.targetBookId);
        if (dupes.length) {
          const p = refused(
            409,
            "import.duplicate",
            "You already have this book",
            "The same file is already in a book you can open.",
          );
          p.extensions = { bookId: dupes[0] };
          throw p;
        }
      }
      return this.insert({
        id: staged.id,
        userId: opts.userId,
        kind: "upload",
        targetBookId: opts.targetBookId ?? null,
        fileName: opts.fileName,
        format,
        sha256: staged.sha256,
        size: staged.size,
        choices: emptyChoices(),
        options: opts.options,
      });
    } catch (e) {
      await rm(this.dir(staged.id), { recursive: true, force: true });
      throw e;
    }
  }

  private checkCanReimport(bookId: string, userId: string, role: string): void {
    if (!canAccess(this.d.db, userId, bookId)) throw new ProblemError(404, "book.not-found", "Book not found");
    const b = this.d.db
      .prepare(`SELECT owner_user_id, current_content_version FROM books WHERE id = ?`)
      .get(bookId) as {
      owner_user_id: string | null;
      current_content_version: string | null;
    };
    if (b.owner_user_id !== userId && role !== "admin") {
      throw refused(403, "import.forbidden", "Not allowed", "Only the book's owner or an admin can replace its text.");
    }
    if (!b.current_content_version) throw refused(409, "import.conflict", "The book has no text to replace", "");
  }

  /** Format, refusing what is not supported or DRM-protected (LIB-4, LIB-5). */
  private sniff(bytes: Buffer, fileName: string): SourceFormat {
    if (isZip(bytes)) {
      try {
        const zip = openEpub(bytes, this.archiveLimits());
        if (!looksLikeEpub(zip)) {
          throw refused(
            415,
            "import.unsupported-format",
            "Unsupported format",
            "Only EPUB and plain text files can be imported.",
          );
        }
        checkDrm(zip);
      } catch (e) {
        if (e instanceof ConversionError) throw this.conversionProblem(e.code, e.message);
        throw e;
      }
      return "epub";
    }
    if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
      throw refused(
        415,
        "import.unsupported-format",
        "Unsupported format",
        "PDF import is not available yet; use EPUB or plain text.",
      );
    }
    if (bytes.length > 68 && bytes.toString("latin1", 60, 68) === "BOOKMOBI") {
      throw refused(
        415,
        "import.unsupported-format",
        "Unsupported format",
        "MOBI and AZW3 need an external converter, which this version does not support yet.",
      );
    }
    if (looksLikeText(bytes) && !/\.(epub|pdf|mobi|azw3?|docx?)$/i.test(fileName)) return "txt";
    throw refused(
      415,
      "import.unsupported-format",
      "Unsupported format",
      "Only EPUB and plain text files can be imported.",
    );
  }

  private conversionProblem(code: string, message: string): ProblemError {
    switch (code) {
      case "drm-protected":
        return refused(
          422,
          "import.drm-protected",
          "The book is protected by DRM",
          "Lore cannot import DRM-protected books and never removes DRM.",
        );
      case "archive-limits":
        return refused(422, "import.archive-limits", "The file is outside the upload limits", message);
      case "unsupported-format":
        return refused(415, "import.unsupported-format", "Unsupported format", message);
      default:
        return refused(422, "import.invalid-file", "The file cannot be read", message);
    }
  }

  private archiveLimits(): { maxEntries: number; maxTotalBytes: number; maxRatio: number } {
    const l = this.d.config.library;
    return { maxEntries: l.maxArchiveEntries, maxTotalBytes: l.maxUnpackedBytes, maxRatio: l.maxCompressionRatio };
  }

  /** Books the user can access that were imported from a file with this hash (LIB-7). */
  private duplicates(sha256: string, userId: string): string[] {
    return (
      this.d.db
        .prepare(
          `SELECT DISTINCT b.id FROM books b JOIN content_versions cv ON cv.book_id = b.id
           WHERE cv.source_hash = ? AND b.status = 'ready' AND ${accessibleBookSql("b")} ORDER BY b.id`,
        )
        .all(sha256, userId, userId) as { id: string }[]
    ).map((r) => r.id);
  }

  private insert(r: {
    id: string;
    userId: string;
    kind: "upload" | "reconvert";
    targetBookId: string | null;
    fileName: string;
    format: SourceFormat;
    sha256: string;
    size: number;
    choices: PreflightChoices;
    options: ImportOptions;
  }): ImportRecordView {
    const now = this.d.clock.now();
    const expires = new Date(now.getTime() + this.d.config.library.importExpiryDays * 86_400_000);
    try {
      this.d.db
        .prepare(
          `INSERT INTO imports (id, requested_by, kind, target_book_id, file_name, format, source_hash, size, status,
             choices, options, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?, ?)`,
        )
        .run(
          r.id,
          r.userId,
          r.kind,
          r.targetBookId,
          r.fileName.slice(0, 255),
          r.format,
          r.sha256,
          r.size,
          JSON.stringify(r.choices),
          JSON.stringify(r.options),
          now.toISOString(),
          now.toISOString(),
          expires.toISOString(),
        );
    } catch (e) {
      if (/UNIQUE constraint failed: imports.target_book_id/.test((e as Error).message)) {
        throw refused(
          409,
          "import.in-progress",
          "An import for this book is already converting",
          "Wait for it to finish.",
        );
      }
      throw e;
    }
    this.enqueue(r.id);
    return this.view(this.row(r.id)!);
  }

  // ---- Conversion ----

  private enqueue(id: string): void {
    this.queue = this.queue
      .then(() => this.convert(id))
      .catch((e: unknown) => {
        this.d.log.error("import conversion failed", { code: "import.internal", importId: id, error: e as Error });
      });
  }

  private async convert(id: string): Promise<void> {
    if (this.closed) return;
    const row = this.row(id);
    if (!row || (row.status !== "received" && row.status !== "converting")) return;
    this.setStatus(id, "converting");
    const l = this.d.config.library;
    const job: ConvertJob = {
      dir: this.dir(id),
      format: row.format,
      fileName: row.file_name,
      limits: { ...this.archiveLimits(), maxPixels: l.maxImagePixels },
    };
    const result = await this.runWorker(job, this.d.conversionTimeoutMs ?? l.conversionTimeoutSeconds * 1000);
    if (this.closed) return;
    const now = this.row(id);
    if (!now || now.status !== "converting") return; // cancelled meanwhile
    if (!result.ok) {
      await this.fail(id, result.code, result.message);
      return;
    }
    try {
      const report = await this.report(now, 1);
      this.d.db
        .prepare(
          `UPDATE imports SET status = 'awaiting-confirmation', report = ?, report_revision = 1, updated_at = ? WHERE id = ? AND status = 'converting'`,
        )
        .run(JSON.stringify(report), this.d.clock.now().toISOString(), id);
    } catch (e) {
      if (e instanceof InvalidChoiceError) await this.fail(id, "invalid-choices", e.message);
      else throw e;
    }
  }

  private runWorker(job: ConvertJob, timeoutMs: number): Promise<ConvertResult> {
    return new Promise((resolve) => {
      const worker = new Worker(new URL("./convert-worker.ts", import.meta.url), {
        workerData: { loreConvert: true, job },
        resourceLimits: { maxOldGenerationSizeMb: 2048 },
        stdout: true,
        stderr: true,
      });
      this.running.add(worker);
      let settled = false;
      const done = (r: ConvertResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.running.delete(worker);
        void worker.terminate();
        resolve(r);
      };
      const timer = setTimeout(
        () =>
          done({
            ok: false,
            code: "conversion-timeout",
            message: "Converting the book took too long and was stopped.",
          }),
        timeoutMs,
      );
      worker.once("message", (m: ConvertResult) => done(m));
      worker.once("error", (e: unknown) => {
        const memory = /memory/i.test((e as Error).message);
        done({
          ok: false,
          code: memory ? "archive-limits" : "conversion-failed",
          message: memory ? "The book needs more memory to convert than allowed." : "The book could not be converted.",
        });
      });
      worker.once("exit", () =>
        done({ ok: false, code: "conversion-failed", message: "The book could not be converted." }),
      );
    });
  }

  private async fail(id: string, code: string, message: string): Promise<void> {
    this.d.db
      .prepare(`UPDATE imports SET status = 'failed', error_code = ?, error_message = ?, updated_at = ? WHERE id = ?`)
      .run(code, message.slice(0, 500), this.d.clock.now().toISOString(), id);
    await rm(this.dir(id), { recursive: true, force: true });
  }

  private setStatus(id: string, status: ImportStatus): void {
    this.d.db
      .prepare(`UPDATE imports SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, this.d.clock.now().toISOString(), id);
  }

  // ---- Preflight ----

  private async raw(id: string): Promise<RawBook> {
    return JSON.parse(await readFile(path.join(this.dir(id), "raw.json"), "utf8")) as RawBook;
  }

  private sourceIdentity(raw: RawBook, sha256: string): string {
    return `${raw.metadata.strongestIdentifier ?? "none"}|sha256:${sha256}`;
  }

  private previous(bookId: string): { version: string; sections: PreviousSections } {
    const version = this.d.text.currentVersion(bookId);
    const rows = this.d.db
      .prepare(`SELECT id, source_ref, title FROM sections WHERE book_id = ? AND content_version = ? ORDER BY ordinal`)
      .all(bookId, version) as { id: string; source_ref: string; title: string | null }[];
    const vt = this.d.text.versionText(bookId, version);
    return {
      version,
      sections: {
        sections: rows.map((r) => {
          const s: PreviousSections["sections"][number] = {
            id: r.id,
            sourceRef: r.source_ref,
            texts: vt.blocks.filter((b) => b.sectionId === r.id).map((b) => b.text),
          };
          if (r.title !== null) s.title = r.title;
          return s;
        }),
      },
    };
  }

  private build(
    row: ImportRow,
    raw: RawBook,
    choices: PreflightChoices,
  ): { built: CanonicalBook; prev?: { version: string } } {
    const prev = row.target_book_id ? this.previous(row.target_book_id) : undefined;
    const built = buildCanonical({
      raw,
      choices,
      sourceIdentity: this.sourceIdentity(raw, row.source_hash),
      ...(prev ? { previous: prev.sections } : {}),
    });
    return prev ? { built, prev: { version: prev.version } } : { built };
  }

  private async report(row: ImportRow, revision: number): Promise<PreflightReport> {
    const raw = await this.raw(row.id);
    const choices = JSON.parse(row.choices) as PreflightChoices;
    const { built, prev } = this.build(row, raw, choices);
    let reimport: PreflightReport["reimport"] = null;
    if (prev && row.target_book_id) {
      const from = this.d.text.versionText(row.target_book_id, prev.version);
      const to = {
        version: built.contentVersion,
        blocks: built.blocks.map((b) => ({ id: b.id, seq: b.seq, sectionId: b.sectionId, text: b.text })),
      };
      const table = buildRemapTable(from, to);
      const anchors = anchorSources.flatMap((f) => f(this.d.db, row.target_book_id!, prev.version));
      const counts: Record<AnchorStatus, number> = { exact: 0, moved: 0, fuzzy: 0, orphaned: 0 };
      for (const r of remapAnchors([table], to, anchors)) counts[r.status]++;
      reimport = {
        fromVersion: prev.version,
        sections: table.summary.sections,
        blocks: table.summary.blocks,
        anchors: counts,
      };
    }
    const options = JSON.parse(row.options) as ImportOptions;
    void options;
    return {
      revision,
      source: {
        format: row.format,
        fileName: row.file_name,
        size: row.size,
        sha256: row.source_hash,
        converter: raw.converter,
        duplicates: this.duplicates(row.source_hash, row.requested_by).filter((b) => b !== row.target_book_id),
      },
      metadata: {
        title: choices.title ?? raw.metadata.title ?? null,
        language: raw.metadata.language ?? null,
        identifiers: raw.metadata.identifiers,
      },
      // The sections as split by the choices, so a split-off section can be given a role or excluded.
      sections: splitSections(raw, new Set(choices.splits)).flatMap((s, ordinal) => {
        const c = choices.sections[s.key] ?? {};
        const splitPoints = s.blocks
          .slice(1)
          .filter((b) => b.type === "heading")
          .map((b) => ({ blockKey: b.key, text: b.text.slice(0, 200) }));
        return [
          {
            key: s.key,
            ordinal,
            title: s.title ?? null,
            level: s.level,
            proposedRole: s.proposal.role,
            confidence: s.proposal.confidence,
            reason: s.proposal.reason,
            role: c.role ?? s.proposal.role,
            words: wordCount(s.blocks),
            blocks: s.blocks.length,
            preselectedExclusion: s.preselectExclude ?? null,
            excluded: c.exclude ?? s.preselectExclude !== undefined,
            mergeWithPrevious: c.mergeWithPrevious ?? false,
            splitAt: s.splitAt ?? null,
            splitPoints,
          },
        ];
      }),
      structure: {
        units: built.units.length,
        note: "Structure detection (units, verse, script) arrives with profile detection.",
      },
      txt: raw.txt ?? null,
      warnings: raw.warnings,
      contentVersion: built.contentVersion,
      stats: built.stats,
      reimport,
    };
  }

  async updatePreflight(id: string, userId: string, revision: number, edits: unknown): Promise<ImportRecordView> {
    const row = this.ownRow(id, userId);
    if (row.status !== "awaiting-confirmation")
      throw refused(
        409,
        "import.not-awaiting-confirmation",
        "The import is not awaiting confirmation",
        `It is ${row.status}.`,
      );
    if (revision !== row.report_revision)
      throw refused(409, "import.stale-revision", "The report has changed", "Reload the report and try again.");
    const choices = mergeChoices(JSON.parse(row.choices) as PreflightChoices, edits);
    const raw = await this.raw(id);
    try {
      this.build(row, raw, choices);
    } catch (e) {
      if (e instanceof InvalidChoiceError)
        throw problems.validation([{ path: e.path, code: "invalid-edit" }], e.message);
      throw e;
    }
    const next = { ...row, choices: JSON.stringify(choices) };
    const report = await this.report(next, revision + 1);
    const changed = this.d.db
      .prepare(
        `UPDATE imports SET choices = ?, report = ?, report_revision = ?, updated_at = ? WHERE id = ? AND report_revision = ?`,
      )
      .run(next.choices, JSON.stringify(report), revision + 1, this.d.clock.now().toISOString(), id, revision);
    if (changed.changes !== 1)
      throw refused(409, "import.stale-revision", "The report has changed", "Reload the report and try again.");
    return this.view(this.row(id)!);
  }

  // ---- Confirm ----

  /**
   * Confirms run one at a time. The server is the only process on its database (exclusive lock, M01),
   * so this queue is the claim: a second confirm of the same import (a double click) only starts once
   * the first has committed, and is then refused before it touches any file.
   */
  confirm(id: string, userId: string, revision: number): Promise<ImportRecordView> {
    const run = this.confirmQueue.then(() => this.confirmNow(id, userId, revision));
    this.confirmQueue = run.catch(() => undefined);
    return run;
  }

  private async confirmNow(id: string, userId: string, revision: number): Promise<ImportRecordView> {
    const row = this.ownRow(id, userId);
    if (row.status !== "awaiting-confirmation")
      throw refused(
        409,
        "import.not-awaiting-confirmation",
        "The import is not awaiting confirmation",
        `It is ${row.status}.`,
      );
    if (revision !== row.report_revision)
      throw refused(409, "import.stale-revision", "The report has changed", "Reload the report and try again.");
    const raw = await this.raw(id);
    const choices = JSON.parse(row.choices) as PreflightChoices;
    const options = JSON.parse(row.options) as ImportOptions;
    const { built, prev } = this.build(row, raw, choices);
    const { db, clock } = this.d;
    const now = clock.now().toISOString();
    const bookId = row.target_book_id ?? uuid7(this.d.ids, clock.now());
    const cv = built.contentVersion;

    if (prev) {
      // Re-import: a consistent backup first (RL6).
      await this.d.backups.backupNow("pre-destructive", `re-import of book ${bookId}`);
    }

    // Files first, written once (content-addressed); removed again if the transaction fails.
    const written: string[] = [];
    const data = this.d.config.paths.data;
    const ext = row.format === "epub" ? "epub" : "txt";
    const sourceRel = path.posix.join("books", bookId, cv, `source.${ext}`);
    const versionExists =
      db.prepare(`SELECT 1 FROM content_versions WHERE book_id = ? AND id = ?`).get(bookId, cv) !== undefined;
    try {
      // A file already at the final path is kept only if it is this exact source (a crash can leave a
      // truncated copy behind); otherwise it is written to a temporary file and renamed into place.
      const sourcePath = path.join(data, sourceRel);
      if (!existsSync(sourcePath) || (await fileSha256(sourcePath)) !== row.source_hash) {
        await mkdir(path.join(data, "books", bookId, cv), { recursive: true });
        await copyFile(path.join(this.dir(id), "source"), sourcePath + ".partial");
        await rename(sourcePath + ".partial", sourcePath);
        written.push(sourceRel);
      }
      for (const a of built.assets) {
        const rel = path.posix.join("books", bookId, "assets", a.id);
        if (existsSync(path.join(data, rel))) continue;
        await mkdir(path.join(data, "books", bookId, "assets"), { recursive: true });
        const tmp = path.join(data, rel + ".partial");
        await writeFile(tmp, await readFile(path.join(this.dir(id), "assets", a.id)));
        await rename(tmp, path.join(data, rel));
        written.push(rel);
      }

      transaction(db, () => {
        const cur = this.row(id)!;
        if (cur.status !== "awaiting-confirmation" || cur.report_revision !== revision) {
          throw refused(409, "import.stale-revision", "The report has changed", "Reload the report and try again.");
        }
        if (!prev) {
          db.prepare(
            `INSERT INTO books (id, owner_user_id, created_at, title, language, identifiers, current_content_version, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ready')`,
          ).run(
            bookId,
            userId,
            now,
            (choices.title ?? raw.metadata.title ?? row.file_name).slice(0, 500),
            raw.metadata.language ?? null,
            JSON.stringify(raw.metadata.identifiers),
            cv,
          );
          const shelf = options.visibility === "private" ? personalShelfId(db, userId) : libraryShelfId(db);
          db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_by, added_at) VALUES (?, ?, ?, ?)`).run(
            bookId,
            shelf,
            userId,
            now,
          );
        }
        if (!versionExists) this.insertVersion(bookId, built, raw, row, choices, sourceRel, prev?.version ?? null, now);
        for (const a of built.assets) {
          db.prepare(
            `INSERT OR IGNORE INTO assets (book_id, id, media_type, size, width, height, role, source_ref, file)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            bookId,
            a.id,
            a.mediaType,
            a.size,
            a.width ?? null,
            a.height ?? null,
            a.role,
            a.sourceRef,
            path.posix.join("books", bookId, "assets", a.id),
          );
        }
        if (prev && prev.version !== cv) {
          // Compare-and-swap on the previous version (LIB-43).
          const swapped = db
            .prepare(`UPDATE books SET current_content_version = ? WHERE id = ? AND current_content_version = ?`)
            .run(cv, bookId, prev.version);
          if (swapped.changes !== 1)
            throw refused(
              409,
              "import.conflict",
              "The book changed",
              "Its text was replaced while this import was open.",
            );
          db.prepare(`UPDATE content_versions SET status = 'retained' WHERE book_id = ? AND id = ?`).run(
            bookId,
            prev.version,
          );
          db.prepare(`UPDATE content_versions SET status = 'current' WHERE book_id = ? AND id = ?`).run(bookId, cv);
          const table = buildRemapTable(this.d.text.versionText(bookId, prev.version), {
            version: cv,
            blocks: built.blocks.map((b) => ({ id: b.id, seq: b.seq, sectionId: b.sectionId, text: b.text })),
          });
          db.prepare(
            `INSERT OR REPLACE INTO remap_tables (book_id, from_version, to_version, blocks, sections, summary, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            bookId,
            prev.version,
            cv,
            JSON.stringify(table.blocks),
            JSON.stringify(table.sections),
            JSON.stringify(table.summary),
            now,
          );
        }
        db.prepare(
          `UPDATE imports SET status = 'confirmed', result_book_id = ?, result_content_version = ?, updated_at = ? WHERE id = ?`,
        ).run(bookId, cv, now, id);
      });
    } catch (e) {
      // Remove only what no committed content version or asset names (LIB-7).
      for (const rel of written) {
        const used =
          db.prepare(`SELECT 1 FROM content_versions WHERE source_file = ?`).get(rel) !== undefined ||
          db.prepare(`SELECT 1 FROM assets WHERE file = ?`).get(rel) !== undefined;
        if (!used) await rm(path.join(data, rel), { force: true });
      }
      throw e;
    }
    await rm(this.dir(id), { recursive: true, force: true });
    if (prev) {
      // Running jobs for the old version are cancelled and facets with changed text become stale here
      // once jobs and facets exist (ingestion, M15).
      if (prev.version !== cv) this.d.events.emit("book.contentVersionChanged", { bookId, from: prev.version, to: cv });
    } else {
      this.d.events.emit("book.ready", { bookId, contentVersion: cv });
    }
    this.d.log.info("import confirmed", { importId: id, bookId, contentVersion: cv, reimport: !!prev });
    return this.view(this.row(id)!);
  }

  private insertVersion(
    bookId: string,
    built: CanonicalBook,
    raw: RawBook,
    row: ImportRow,
    choices: PreflightChoices,
    sourceRel: string,
    previous: string | null,
    now: string,
  ): void {
    const { db } = this.d;
    const cv = built.contentVersion;
    db.prepare(
      `INSERT INTO content_versions (book_id, id, previous_id, converter_id, converter_version, normalisation_version,
         source_format, source_hash, source_identity, source_file, choices, stats, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      bookId,
      cv,
      previous,
      raw.converter.id,
      raw.converter.version,
      built.normalisationVersion,
      row.format,
      row.source_hash,
      this.sourceIdentity(raw, row.source_hash),
      sourceRel,
      JSON.stringify(choices),
      JSON.stringify(built.stats),
      previous ? "retained" : "current",
      now,
    );
    const insSection = db.prepare(
      `INSERT INTO sections (book_id, content_version, id, ordinal, role, counts, title, level, source_ref, first_seq, last_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const range = new Map<string, [number, number]>();
    for (const b of built.blocks) {
      const r = range.get(b.sectionId);
      range.set(b.sectionId, r ? [r[0], b.seq] : [b.seq, b.seq]);
    }
    for (const s of built.sections) {
      const r = range.get(s.id) ?? [0, -1];
      insSection.run(
        bookId,
        cv,
        s.id,
        s.ordinal,
        s.role,
        s.counts ? 1 : 0,
        s.title ?? null,
        s.level ?? null,
        s.sourceRef,
        r[0],
        r[1],
      );
    }
    const insBlock = db.prepare(
      `INSERT INTO blocks (book_id, content_version, seq, id, section_id, type, text, marks, attrs, unit_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const b of built.blocks) {
      insBlock.run(
        bookId,
        cv,
        b.seq,
        b.id,
        b.sectionId,
        b.type,
        b.text,
        JSON.stringify(b.marks),
        JSON.stringify(b.attrs),
        b.unitId ?? null,
      );
    }
  }

  // ---- Cancel, reconvert, expire ----

  /** Runs in the confirm queue, so a cancel never removes files a confirm is reading. */
  cancel(id: string, userId: string): Promise<ImportRecordView> {
    const run = this.confirmQueue.then(() => this.cancelNow(id, userId));
    this.confirmQueue = run.catch(() => undefined);
    return run;
  }

  private async cancelNow(id: string, userId: string): Promise<ImportRecordView> {
    const row = this.ownRow(id, userId);
    if (!ACTIVE.includes(row.status))
      throw refused(409, "import.not-awaiting-confirmation", "The import cannot be cancelled", `It is ${row.status}.`);
    this.setStatus(id, "cancelled");
    await rm(this.dir(id), { recursive: true, force: true });
    return this.view(this.row(id)!);
  }

  /** Re-convert the stored source of the current version, with new preflight choices (LIB-41). */
  async reconvert(
    bookId: string,
    userId: string,
    role: "admin" | "member" | "supervised",
    choices: unknown,
  ): Promise<ImportRecordView> {
    if (role === "supervised")
      throw refused(403, "import.forbidden", "Not allowed", "Supervised readers cannot change books.");
    this.checkCanReimport(bookId, userId, role);
    const cv = this.d.text.currentVersion(bookId);
    const v = this.d.db
      .prepare(
        `SELECT source_file, source_format, source_hash, choices FROM content_versions WHERE book_id = ? AND id = ?`,
      )
      .get(bookId, cv) as { source_file: string; source_format: SourceFormat; source_hash: string; choices: string };
    const id = uuid7(this.d.ids, this.d.clock.now());
    await mkdir(this.dir(id), { recursive: true });
    const src = path.join(this.d.config.paths.data, v.source_file);
    await copyFile(src, path.join(this.dir(id), "source"));
    const size = (await stat(src)).size;
    const base = JSON.parse(v.choices) as PreflightChoices;
    const merged = choices === undefined ? base : mergeChoices(base, choices);
    try {
      return this.insert({
        id,
        userId,
        kind: "reconvert",
        targetBookId: bookId,
        fileName: path.posix.basename(v.source_file),
        format: v.source_format,
        sha256: v.source_hash,
        size,
        choices: merged,
        options: { visibility: "library", allowDuplicate: true },
      });
    } catch (e) {
      await rm(this.dir(id), { recursive: true, force: true });
      throw e;
    }
  }

  /** Expire unconfirmed imports and remove their files (LIB-27). Returns how many expired. */
  /** Expire unconfirmed imports (LIB-27). Runs in the confirm queue, so it never removes files a confirm is reading. */
  expire(): Promise<number> {
    const run = this.confirmQueue.then(() => this.expireNow());
    this.confirmQueue = run.catch(() => undefined);
    return run;
  }

  private async expireNow(): Promise<number> {
    const now = this.d.clock.now().toISOString();
    const rows = this.d.db
      .prepare(`SELECT id FROM imports WHERE status IN ('awaiting-confirmation', 'failed') AND expires_at <= ?`)
      .all(now) as { id: string }[];
    let expired = 0;
    for (const r of rows) {
      const changed = this.d.db
        .prepare(
          `UPDATE imports SET status = 'expired', updated_at = ?
           WHERE id = ? AND status IN ('awaiting-confirmation', 'failed')`,
        )
        .run(now, r.id);
      if (changed.changes !== 1) continue;
      expired++;
      await rm(this.dir(r.id), { recursive: true, force: true });
    }
    return expired;
  }

  // ---- Reads ----

  private row(id: string): ImportRow | undefined {
    return this.d.db.prepare(`SELECT * FROM imports WHERE id = ?`).get(id) as ImportRow | undefined;
  }

  /** Imports are visible only to the user who started them. */
  private ownRow(id: string, userId: string): ImportRow {
    const row = this.row(id);
    if (!row || row.requested_by !== userId) throw importNotFound();
    return row;
  }

  get(id: string, userId: string): ImportRecordView {
    return this.view(this.ownRow(id, userId));
  }

  private view(r: ImportRow): ImportRecordView {
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      fileName: r.file_name,
      format: r.format,
      size: r.size,
      targetBookId: r.target_book_id,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      error: r.error_code ? { code: r.error_code, message: r.error_message ?? "" } : null,
      report: r.status === "awaiting-confirmation" && r.report ? (JSON.parse(r.report) as PreflightReport) : null,
      result:
        r.result_book_id && r.result_content_version
          ? { bookId: r.result_book_id, contentVersion: r.result_content_version }
          : null,
    };
  }
}

/** Merge preflight edits into choices. Unknown shapes are a validation error. */
export function mergeChoices(base: PreflightChoices, edits: unknown): PreflightChoices {
  const bad = (p: string): ProblemError => problems.validation([{ path: p, code: "invalid" }]);
  if (!edits || typeof edits !== "object" || Array.isArray(edits)) throw bad("edits");
  const e = edits as Record<string, unknown>;
  const out: PreflightChoices = { ...base, sections: { ...base.sections }, splits: [...base.splits] };
  for (const k of Object.keys(e)) if (!["title", "sections", "splits"].includes(k)) throw bad(`edits.${k}`);
  if (e["title"] !== undefined) {
    if (typeof e["title"] !== "string" || !e["title"].trim() || e["title"].length > 500) throw bad("edits.title");
    out.title = e["title"].trim();
  }
  if (e["splits"] !== undefined) {
    if (!Array.isArray(e["splits"]) || e["splits"].some((x) => typeof x !== "string")) throw bad("edits.splits");
    out.splits = [...new Set(e["splits"] as string[])];
  }
  if (e["sections"] !== undefined) {
    const s = e["sections"];
    if (!s || typeof s !== "object" || Array.isArray(s)) throw bad("edits.sections");
    for (const [key, v] of Object.entries(s as Record<string, unknown>)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`edits.sections.${key}`);
      const c: PreflightChoices["sections"][string] = { ...(out.sections[key] ?? {}) };
      for (const [f, x] of Object.entries(v as Record<string, unknown>)) {
        if (f === "role" && (x === null || typeof x === "string")) {
          if (x === null) delete c.role;
          else c.role = x as NonNullable<typeof c.role>;
        } else if ((f === "exclude" || f === "mergeWithPrevious") && typeof x === "boolean") c[f] = x;
        else throw bad(`edits.sections.${key}.${f}`);
      }
      out.sections[key] = c;
    }
  }
  return out;
}

async function fileSha256(p: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(p)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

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
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { accessibleBookSql, canAccess } from "../access/books.ts";
import { libraryShelfId, personalShelfId } from "../accounts/users.ts";
import type { BackupService } from "../backups/service.ts";
import type { ProviderLayer } from "../ai/layer.ts";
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
import { type ConvertJob, type ConvertNeeds, type ConvertResult, diskFullMessage } from "./convert-worker.ts";
import { DiskRoom } from "./disk-room.ts";
import { checkDrm, ConversionError, looksLikeEpub, openEpub } from "./epub.ts";
import { type Anchor, type AnchorStatus, buildRemapTable, remapAnchors, type RemapTable } from "./remap.ts";
import { wordCount } from "./roles.ts";
import type { Settings } from "../settings.ts";
import { BLOCK_BYTES, diskSpace, privateBytes } from "./storage.ts";
import type { CanonicalText } from "./text.ts";
import { looksLikeText } from "./txt.ts";
import type { SourceMetadata } from "../importers/adapter.ts";
import {
  applyEdit,
  nameKey,
  type BookMetadata,
  parseMetadataEdit,
  type Provenance,
  readMetadata,
  sourceMetadata,
  writeMetadata,
} from "./metadata.ts";
import {
  type BoundaryPolicy,
  detectStructure,
  getProfile,
  listProfiles,
  type ProfileProposal,
  PROFILE_THRESHOLD,
  proposeProfile,
  fromMetadata,
  resolveProfile,
  type StructureResult,
} from "./profiles.ts";
import {
  type AiCheck,
  type AiCheckReport,
  aiCheckTimeoutMs,
  applyAiCheck,
  runAiCheck,
  withCheckedRoles,
} from "./ai-check.ts";
import {
  type BookChoices,
  emptyChoices,
  type PreflightChoices,
  type RawBook,
  type RightsChoice,
  type SourceFormat,
} from "./types.ts";
import { isZip, type ZipReader } from "./zip.ts";

export type ImportStatus =
  "received" | "converting" | "awaiting-confirmation" | "confirmed" | "failed" | "cancelled" | "expired";

export interface ImportOptions {
  visibility: "library" | "private";
  allowDuplicate: boolean;
  /**
   * Set by the server for its own imports (bundled samples, importers): the rights label, and for an
   * importer the identifiers that replace the file's own and the provenance to record (LIB-55).
   */
  preset?: {
    rights: RightsChoice;
    identifiers?: { scheme: string; value: string }[];
    /** The source's catalogue record, merged over the file's metadata (see mergeSourceMetadata). */
    metadata?: SourceMetadata;
    provenance?: SourceProvenance;
  };
  /** Confirm without a person when the preflight is confident and has no warnings (importer jobs, LIB-26). */
  autoConfirm?: boolean;
  /** False for a book whose structure is known already (the bundled samples): no AI check at import. */
  aiCheck?: false;
  /** The importer job this import comes from: it records the import in the same transaction (RL4). */
  importerJobId?: string;
}

/** Where an importer's book came from and what was removed from it (LIB-55). */
export interface SourceProvenance {
  source: string;
  sourceBookId: string;
  sourceUrl: string;
  edition: string;
  retrievedAt: string;
  treatment: "stripped" | "unchanged";
  removed: string[];
}

/**
 * Every confidence an importer job must reach to confirm itself (LIB-26): the same bar as a profile
 * proposal (LIB-21), for the profile and for each section's role. A book opens in full without a person
 * only when its metadata names its kind and no other, never on the AI check's word.
 */
export const AUTO_CONFIRM_THRESHOLD = PROFILE_THRESHOLD;

/** Whether a preflight report may be confirmed without a person (LIB-26). */
export function confidentReport(r: PreflightReport): boolean {
  return (
    r.warnings.length === 0 &&
    r.source.duplicates.length === 0 &&
    r.profile.profileId !== null &&
    r.profile.confidence >= AUTO_CONFIRM_THRESHOLD &&
    (r.profile.policy !== "open" ||
      r.profile.available.every(
        (p) => fromMetadata(r.profile.signals.filter((s) => s.profileId === p.id)) === (p.id === r.profile.profileId),
      )) &&
    r.sections.every((s) => s.confidence >= AUTO_CONFIRM_THRESHOLD)
  );
}

/** Library events (LIB §2). Consumers arrive with later milestones. */
export interface LibraryEventMap {
  "book.ready": [{ bookId: string; contentVersion: string }];
  "book.contentVersionChanged": [{ bookId: string; from: string; to: string }];
  "book.profileChanged": [{ bookId: string; profileId: string | null }];
  "book.deleted": [{ bookId: string }];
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
  /** Every metadata field with where it came from (LIB-31). */
  metadata: BookMetadata & { provenance: Provenance };
  cover: {
    /** The source's declared cover, if it had a usable one. */
    source: { id: string; width: number; height: number } | null;
    /** On a re-import, the book's cover now; `keep` leaves it as it is. */
    current: "source" | "upload" | "generated" | null;
    chosen: "source" | "generated" | "keep";
  };
  rights: RightsChoice;
  profile: ProfileProposal & {
    chosen: { profileId: string | null; facets: string[]; policy: BoundaryPolicy };
    available: { id: string; label: string; policy: BoundaryPolicy }[];
  };
  sections: {
    key: string;
    ordinal: number;
    title: string | null;
    level: number;
    proposedRole: string;
    confidence: number;
    reason: string;
    /** What the AI check made of the rules' role, where it was asked. */
    aiCheck: "agreed" | "changed" | "unsure" | null;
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
  structure: {
    units: number;
    note: string;
    /** False when the reader rejected units (LIB-23). */
    accepted: boolean;
    /** The units the text will have, with raw block keys for editing their starts. */
    list: { startKey: string; kind: string; label: string | null; startSeq: number; endSeq: number; text: string }[];
    facets: StructureResult[];
  };
  /** The AI check's calls (LIB-22); null when none was made. */
  aiCheck: AiCheckReport | null;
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
  settings: Settings;
  /** The provider layer for the AI check at import (LIB-22); absent, imports use the rules alone. */
  layer?: () => ProviderLayer;
  /** Overrides the configured conversion timeout (tests). */
  conversionTimeoutMs?: number;
  /** Free bytes on the data disk (tests). */
  freeBytes?: () => Promise<number>;
}

/** What imports aim to leave free on the disk, for the database, its backups and small files. */
export const DISK_RESERVE_BYTES = 256 * 1024 * 1024;
/** How much room an upload claims at a time: its size is not known until it ends. */
const DISK_CLAIM_BYTES = 16 * 1024 * 1024;
/** Imports one account may have open (converting or waiting for confirmation) at a time. */
export const MAX_OPEN_IMPORTS = 200;
/** A conversion that the server went down in this many times is not tried again. */
const MAX_INTERRUPTIONS = 2;
/** A real encryption.xml lists a few fonts; a larger one is read by the worker, not on this thread. */
const DRM_CHECK_BYTES = 64 * 1024;
const STAGING_MAX_AGE_MS = 86_400_000;

interface CheckedBook {
  raw: RawBook;
  report: AiCheckReport | null;
  /** What kind of book the AI check read. */
  kind: ProfileProposal["modelCall"];
}

const ACTIVE: ImportStatus[] = ["received", "converting", "awaiting-confirmation"];

const importNotFound = (): ProblemError => new ProblemError(404, "import.not-found", "Import not found");

function refused(status: number, code: string, title: string, detail: string): ProblemError {
  return new ProblemError(status, code, title, detail);
}

const diskFull = (): ProblemError =>
  refused(507, "import.disk-full", "The server's disk is nearly full", "Ask an admin to free some space.");

const drmCheckIsQuick = (zip: ZipReader): boolean => (zip.size("META-INF/encryption.xml") ?? 0) <= DRM_CHECK_BYTES;

/** Bytes a book's text, images and covers will take (the source file is counted separately). */
function storedBytes(built: CanonicalBook, raw: RawBook): number {
  let n = 0;
  for (const b of built.blocks)
    n += Buffer.byteLength(b.text) + JSON.stringify(b.marks).length + JSON.stringify(b.attrs).length;
  for (const a of built.assets) n += a.size;
  for (const c of raw.cover?.sizes ?? []) n += c.bytes;
  return n;
}

export class ImportService {
  private readonly d: ImportServiceDeps;
  private queue: Promise<void> = Promise.resolve();
  private confirmQueue: Promise<unknown> = Promise.resolve();
  private sniffQueue: Promise<unknown> = Promise.resolve();
  private readonly running = new Set<Worker>();
  private closed = false;
  /** Stops an AI check under way when the server closes. */
  private readonly closing = new AbortController();
  /** The import an AI check is running for, so cancelling it stops the questions. */
  private checking: { id: string; stop: AbortController } | null = null;

  private readonly room: DiskRoom;

  constructor(d: ImportServiceDeps) {
    this.d = d;
    this.room = new DiskRoom(
      async () =>
        d.freeBytes ? { freeBytes: await d.freeBytes(), blockBytes: BLOCK_BYTES } : await diskSpace(this.stagingRoot),
      DISK_RESERVE_BYTES,
    );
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
    this.closing.abort();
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
    const limit = this.uploadLimit();
    let size = 0;
    const file = createWriteStream(path.join(dir, "source"));
    const room = this.room.claim(() => file.bytesWritten);
    let allowed = 0;
    // A refusal is still answered, so stopping early must not destroy the request.
    const source = body instanceof Readable ? body.iterator({ destroyOnReturn: false }) : body;
    try {
      await pipeline(async function* () {
        for await (const chunk of source as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > limit) throw problems.bodyTooLarge(limit);
          if (size > allowed) {
            const more = await room.extend(size + DISK_CLAIM_BYTES, { min: size });
            if (more === null) throw diskFull();
            allowed = more;
          }
          hash.update(chunk);
          yield chunk;
        }
      }, file);
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw (e as NodeJS.ErrnoException).code === "ENOSPC" ? diskFull() : e;
    } finally {
      room.release();
    }
    if (size === 0) {
      await rm(dir, { recursive: true, force: true });
      throw problems.validation([{ path: "body", code: "empty" }], "The upload is empty.");
    }
    return { id, size, sha256: hash.digest("hex") };
  }

  /** Run `write`, which writes one file of `bytes` to the data disk, or refuse when that would leave too little free. */
  private async withRoom<T>(bytes: number, write: () => Promise<T>): Promise<T> {
    const room = this.room.claim();
    try {
      if ((await room.extend(bytes)) === null) throw diskFull();
      return await write();
    } finally {
      room.release();
    }
  }

  /** The upload size limit: the configured maximum, or an admin's lower limit (SRV-41). */
  uploadLimit(): number {
    const max = this.d.config.library.maxUploadBytes;
    const set = this.d.settings.get("library.uploadLimitBytes");
    return set > 0 ? Math.min(set, max) : max;
  }

  /** Remove a received upload that will not be started. */
  discard(staged: { id: string }): Promise<void> {
    return rm(this.dir(staged.id), { recursive: true, force: true });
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
      else this.checkShelf(opts.options.visibility, opts.userId, opts.role, staged.size);
      const format = await this.sniffStaged(staged.id, opts.fileName);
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

  /**
   * The library settings a new book must meet (SRV-41): checked when the upload starts and again at
   * confirm, since an import can wait in preflight while an admin changes the settings or other private
   * books fill the quota. Admins are exempt from the library rule, as with moving a book.
   */
  private checkShelf(visibility: ImportOptions["visibility"], userId: string, role: string, bytes: number): void {
    if (visibility === "library" && role !== "admin" && !this.d.settings.get("library.membersMayAdd")) {
      throw refused(
        403,
        "import.library-admins-only",
        "Only admins add books to the library here",
        "Add it as a private book instead; an admin can move it to the library.",
      );
    }
    if (visibility === "private") {
      const quota = this.d.settings.get("library.privateQuotaBytes");
      if (quota > 0 && privateBytes(this.d.db, this.d.config.paths.data, userId) + bytes > quota) {
        throw refused(
          413,
          "import.quota-exceeded",
          "Your private shelf is full",
          "Adding this book would go over your storage quota for private books. Ask an admin, or remove a private book.",
        );
      }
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

  /** One file at a time, so many uploads finishing together do not all sit in memory. */
  private sniffStaged(id: string, fileName: string): Promise<SourceFormat> {
    const run = this.sniffQueue.then(async () =>
      this.sniff(await readFile(path.join(this.dir(id), "source")), fileName),
    );
    this.sniffQueue = run.catch(() => undefined);
    return run;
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
        if (drmCheckIsQuick(zip)) checkDrm(zip); // Otherwise the conversion refuses it.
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
    const open = this.d.db
      .prepare(
        `SELECT COUNT(*) AS n FROM imports
         WHERE requested_by = ? AND status IN ('received', 'converting', 'awaiting-confirmation')`,
      )
      .get(r.userId) as { n: number };
    if (open.n >= MAX_OPEN_IMPORTS)
      throw refused(
        409,
        "import.too-many-open",
        "Too many imports are open",
        "Confirm or cancel some of the books you have already uploaded first.",
      );
    try {
      transaction(this.d.db, () => {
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
        // A fetch job and its import are recorded together, so a restart never starts the import twice.
        if (r.options.importerJobId) {
          this.d.db
            .prepare(`UPDATE importer_jobs SET status = 'imported', import_id = ?, updated_at = ? WHERE id = ?`)
            .run(r.id, now.toISOString(), r.options.importerJobId);
        }
      });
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
      .catch(async (e: unknown) => {
        this.d.log.error("import conversion failed", { code: "import.internal", importId: id, error: e as Error });
        if (!this.closed && this.row(id)?.status === "converting")
          await this.fail(id, "conversion-failed", "The book could not be converted.");
      })
      .catch((e: unknown) => {
        this.d.log.error("import failure not recorded", { code: "import.internal", error: e as Error });
      });
  }

  /**
   * Convert one import. A file next to the upload counts the times it was started and never finished: a
   * book that takes the server down with it is given up on, not tried again at every start.
   */
  private async convert(id: string): Promise<void> {
    if (this.closed) return;
    const row = this.row(id);
    if (!row || (row.status !== "received" && row.status !== "converting")) return;
    const marker = path.join(this.dir(id), "attempts");
    const interrupted = Number(await readFile(marker, "utf8").catch(() => "0")) || 0;
    if (interrupted >= MAX_INTERRUPTIONS)
      return this.fail(id, "conversion-interrupted", "The server stopped twice while converting this book.");
    await writeFile(marker, String(interrupted + 1)).catch(() => undefined);
    try {
      await this.convertRow(id, row);
    } finally {
      await rm(marker, { force: true });
    }
  }

  private async convertRow(id: string, row: ImportRow): Promise<void> {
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
    await this.aiCheck(now);
    if (this.closed || this.row(id)?.status !== "converting") return; // cancelled while the model answered
    try {
      const report = await this.report(now, 1);
      this.d.db
        .prepare(
          `UPDATE imports SET status = 'awaiting-confirmation', report = ?, report_revision = 1, updated_at = ? WHERE id = ? AND status = 'converting'`,
        )
        .run(JSON.stringify(report), this.d.clock.now().toISOString(), id);
      if ((JSON.parse(now.options) as ImportOptions).autoConfirm && confidentReport(report)) {
        // LIB-26: an importer job confirms itself; if that fails it simply waits for a person.
        await this.confirm(id, now.requested_by, 1).catch((e: unknown) =>
          this.d.log.warn("automatic confirmation failed", { importId: id, error: (e as Error).message }),
        );
      }
    } catch (e) {
      if (e instanceof InvalidChoiceError) await this.fail(id, "invalid-choices", e.message);
      else throw e;
    }
  }

  /**
   * The AI check (LIB-22): asked once per import, its answers kept beside the converted text. An import
   * resumed after a restart uses the answers it already has. It can only add to the report, so any failure
   * leaves the rules' proposals as they are.
   */
  private async aiCheck(row: ImportRow): Promise<void> {
    const options = JSON.parse(row.options) as ImportOptions;
    if (!this.d.layer || options.aiCheck === false || !this.d.settings.get("library.aiCheck")) return;
    const file = path.join(this.dir(row.id), "ai-check.json");
    if (existsSync(file)) return;
    const stop = new AbortController();
    this.checking = { id: row.id, stop };
    try {
      const check = await runAiCheck(this.d.layer(), await this.converted(row.id), {
        choices: JSON.parse(row.choices) as PreflightChoices,
        askBook: row.target_book_id === null,
        payerUserId: row.requested_by,
        importId: row.id,
        signal: AbortSignal.any([this.closing.signal, stop.signal, AbortSignal.timeout(aiCheckTimeoutMs)]),
      });
      if (!check || this.closed || stop.signal.aborted) return;
      await writeFile(file + ".partial", JSON.stringify(check));
      await rename(file + ".partial", file);
    } catch (e) {
      this.d.log.warn("the AI check at import failed", { importId: row.id, error: (e as Error).message });
    } finally {
      this.checking = null;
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
      const room = this.room.claim();
      const done = (r: ConvertResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.running.delete(worker);
        // The room is given back once the thread has ended, since it may be writing until then.
        void worker.terminate().finally(() => room.release());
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
      const full = (): void => done({ ok: false, code: "disk-full", message: diskFullMessage });
      worker.on("message", (m: ConvertResult | ConvertNeeds) => {
        if ("ok" in m) return done(m);
        room.extend(m.needs, { files: m.files }).then((ok) => {
          if (ok === null) full();
          else if (!settled) worker.postMessage("write");
        }, full);
      });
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

  /** The book as the converter wrote it. */
  private async converted(id: string): Promise<RawBook> {
    return JSON.parse(await readFile(path.join(this.dir(id), "raw.json"), "utf8")) as RawBook;
  }

  /** The converted book with the AI check's answers in its proposals: what every report and confirm reads. */
  private async checked(id: string): Promise<CheckedBook> {
    const file = path.join(this.dir(id), "ai-check.json");
    const check = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as AiCheck) : null;
    return { ...applyAiCheck(await this.converted(id), check), kind: check?.book ?? null };
  }

  /** LD1: the strongest identifier (an importer's source id replaces the file's own) and the file hash. */
  private sourceIdentity(raw: RawBook, row: ImportRow): string {
    const preset = (JSON.parse(row.options) as ImportOptions).preset?.identifiers?.[0];
    const strongest = preset ? `${preset.scheme}:${preset.value}` : raw.metadata.strongestIdentifier;
    return `${strongest ?? "none"}|sha256:${row.source_hash}`;
  }

  private previous(bookId: string): { version: string; sections: PreviousSections } {
    const version = this.d.text.currentVersion(bookId);
    const rows = this.d.db
      .prepare(`SELECT id, source_ref, title FROM sections WHERE book_id = ? AND content_version = ? ORDER BY ordinal`)
      .all(bookId, version) as { id: string; source_ref: string; title: string | null }[];
    const texts = new Map<string, string[]>();
    for (const b of this.d.text.versionText(bookId, version).blocks) {
      const list = texts.get(b.sectionId);
      if (list) list.push(b.text);
      else texts.set(b.sectionId, [b.text]);
    }
    return {
      version,
      sections: {
        sections: rows.map((r) => {
          const s: PreviousSections["sections"][number] = {
            id: r.id,
            sourceRef: r.source_ref,
            texts: texts.get(r.id) ?? [],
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
      sourceIdentity: this.sourceIdentity(raw, row),
      ...(prev ? { previous: prev.sections } : {}),
    });
    return prev ? { built, prev: { version: prev.version } } : { built };
  }

  private async report(row: ImportRow, revision: number): Promise<PreflightReport> {
    const checked = await this.checked(row.id);
    const { raw, kind } = checked;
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
    const book = this.bookChoices(row, raw, choices, kind);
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
      metadata: { ...book.meta, provenance: book.provenance },
      cover: {
        source: raw.cover
          ? {
              id: raw.cover.id,
              width: raw.cover.sizes.at(-1)!.width,
              height: raw.cover.sizes.at(-1)!.height,
            }
          : null,
        current: book.currentCover,
        chosen: book.cover,
      },
      rights: book.rights,
      profile: {
        ...book.proposal,
        chosen: book.profile,
        available: listProfiles().map((p) => ({ id: p.id, label: p.label, policy: p.policy })),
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
            aiCheck: s.proposal.ai ?? null,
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
        note: built.units.length
          ? "Units are independent pieces (entries, essays, discourses) that can be read, cited and bounded on their own. Reject them, or edit where they start."
          : choices.units?.accept === false
            ? "Units were rejected, so the text stays plain prose."
            : "No units: the text stays plain prose.",
        accepted: choices.units?.accept !== false,
        list: unitList(built),
        facets: book.structure,
      },
      aiCheck: checked.report,
      txt: raw.txt ?? null,
      warnings: raw.warnings,
      contentVersion: built.contentVersion,
      stats: built.stats,
      reimport,
    };
  }

  /** What the book record will be: metadata, cover, rights and profile, from the source and the choices. */
  private bookChoices(
    row: ImportRow,
    raw: RawBook,
    choices: PreflightChoices,
    kind: CheckedBook["kind"],
  ): {
    meta: BookMetadata;
    provenance: Provenance;
    cover: "source" | "generated" | "keep";
    currentCover: "source" | "upload" | "generated" | null;
    rights: RightsChoice;
    structure: StructureResult[];
    proposal: ProfileProposal;
    profile: { profileId: string | null; facets: string[]; policy: BoundaryPolicy };
  } {
    const options = JSON.parse(row.options) as ImportOptions;
    const at = row.updated_at;
    const b = choices.book ?? {};
    // The reader's unit choices count: rejected units do not argue for a profile (LIB-23).
    const structure = detectStructure(raw).map((r) =>
      r.facet === "units" && choices.units?.accept === false ? { ...r, applied: false, units: [] } : r,
    );
    const proposal = proposeProfile(raw, structure, kind);
    if (row.target_book_id) {
      // A re-import replaces the text only; the book keeps its metadata, cover, rights and profile unless
      // the preflight edits them.
      const { db } = this.d;
      let md = readMetadata(db, row.target_book_id);
      if (b.metadata) md = applyEdit(md, parseMetadataEdit(b.metadata), row.requested_by, at);
      if (choices.title !== undefined) md = applyEdit(md, { title: choices.title }, row.requested_by, at);
      const cur = db
        .prepare(
          `SELECT cover_kind, rights_label, rights_source, rights_source_id, rights_note FROM books WHERE id = ?`,
        )
        .get(row.target_book_id) as {
        cover_kind: string;
        rights_label: RightsChoice["label"];
        rights_source: string | null;
        rights_source_id: string | null;
        rights_note: string | null;
      };
      const prof = db
        .prepare(`SELECT profile_id, facets, policy FROM book_profiles WHERE book_id = ?`)
        .get(row.target_book_id) as { profile_id: string | null; facets: string; policy: BoundaryPolicy } | undefined;
      const rights: RightsChoice = { label: cur.rights_label };
      if (cur.rights_source) rights.source = cur.rights_source;
      if (cur.rights_source_id) rights.sourceId = cur.rights_source_id;
      if (cur.rights_note) rights.note = cur.rights_note;
      return {
        ...md,
        // The cover stays as it is (an upload included) unless the preflight picks one.
        cover: b.cover ?? "keep",
        currentCover: cur.cover_kind as "source" | "upload" | "generated",
        rights: b.rights ?? rights,
        structure,
        proposal,
        profile: b.profile
          ? resolveProfile(b.profile.profileId, b.profile.policy)
          : prof
            ? { profileId: prof.profile_id, facets: JSON.parse(prof.facets) as string[], policy: prof.policy }
            : { profileId: proposal.profileId, facets: proposal.facets, policy: proposal.policy },
      };
    }
    let md = sourceMetadata(raw.metadata, row.file_name.replace(/\.[a-z0-9]+$/i, ""));
    if (options.preset) {
      for (const f of Object.keys(md.provenance) as (keyof Provenance)[]) {
        if (md.provenance[f]?.kind === "source") md.provenance[f] = { kind: "importer" };
      }
      if (options.preset.identifiers) {
        md.meta.identifiers = options.preset.identifiers.map((i) => ({ ...i }));
        md.provenance.identifiers = { kind: "importer" };
      }
      if (options.preset.metadata) md = mergeSourceMetadata(md, options.preset.metadata);
    }
    if (b.metadata) md = applyEdit(md, parseMetadataEdit(b.metadata), row.requested_by, at);
    if (choices.title !== undefined) md = applyEdit(md, { title: choices.title }, row.requested_by, at);
    const profile = b.profile
      ? resolveProfile(b.profile.profileId, b.profile.policy)
      : { profileId: proposal.profileId, facets: proposal.facets, policy: proposal.policy };
    return {
      ...md,
      cover: b.cover ?? (raw.cover ? "source" : "generated"),
      currentCover: null,
      rights: b.rights ?? options.preset?.rights ?? { label: "user-supplied" },
      structure,
      proposal,
      profile,
    };
  }

  async updatePreflight(
    id: string,
    userId: string,
    role: "admin" | "member" | "supervised",
    revision: number,
    edits: unknown,
  ): Promise<ImportRecordView> {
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
    // The book may have been taken out of this reader's hands since the upload.
    if (row.target_book_id) this.checkCanReimport(row.target_book_id, userId, role);
    const choices = mergeChoices(JSON.parse(row.choices) as PreflightChoices, edits, role);
    const { raw, kind } = await this.checked(id);
    if (choices.book?.cover === "source" && !raw.cover)
      throw problems.validation([{ path: "edits.cover", code: "invalid-edit" }], "The book has no cover of its own.");
    let built: CanonicalBook;
    try {
      built = this.build(row, raw, choices).built;
    } catch (e) {
      if (e instanceof InvalidChoiceError)
        throw problems.validation([{ path: e.path, code: "invalid-edit" }], e.message);
      throw e;
    }
    // The policy in effect (chosen, kept from the book on re-import, or proposed) needs the units the text
    // will have, after the reader's unit choices (LIB-23).
    const next = { ...row, choices: JSON.stringify(choices) };
    if (this.bookChoices(next, raw, choices, kind).profile.policy === "per-unit" && built.units.length === 0)
      throw problems.validation(
        [{ path: choices.book?.profile ? "edits.profile.policy" : "edits.units", code: "invalid-edit" }],
        "The per-unit policy needs essays, poems or entries detected as units.",
      );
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
    const options = JSON.parse(row.options) as ImportOptions;
    // The rules as they are now, with the role the account has now: an import can wait for days.
    const checkAllowed = (bytes: number): void => {
      const role = (this.d.db.prepare(`SELECT role FROM users WHERE id = ?`).get(userId) as { role: string }).role;
      if (row.target_book_id) this.checkCanReimport(row.target_book_id, userId, role);
      // Confirms run one at a time, so the quota here counts every book confirmed before this one.
      else this.checkShelf(options.visibility, userId, role, bytes);
    };
    checkAllowed(row.size);
    const { raw, kind, report: check } = await this.checked(id);
    const choices = JSON.parse(row.choices) as PreflightChoices;
    const { built, prev } = this.build(row, raw, choices);
    const kept = check ? withCheckedRoles(raw, choices) : choices;
    const book = this.bookChoices(row, raw, choices, kind);
    // Checked again against the final build: a re-import can inherit per-unit for a text with no units.
    if (book.profile.policy === "per-unit" && built.units.length === 0)
      throw refused(
        409,
        "import.policy-needs-units",
        "The per-unit policy needs units",
        "This text has no essays, poems or entries detected as units. Choose another policy, or keep the units.",
      );
    // What the book will take once unpacked, as the quota counts it afterwards.
    const bytes = row.size + storedBytes(built, raw);
    checkAllowed(bytes);
    const { db, clock } = this.d;
    const now = clock.now().toISOString();
    const bookId = row.target_book_id ?? uuid7(this.d.ids, clock.now());
    const cv = built.contentVersion;
    // The cover is written for a new book, or when the preflight chose one for a re-import.
    const writeCover = book.cover !== "keep";
    const sourceCover = writeCover && book.cover === "source" ? raw.cover : undefined;

    if (prev) {
      // Re-import: a consistent backup first (RL6).
      await this.d.backups.backupNow("pre-destructive", `re-import of book ${bookId}`);
    }

    // Files first, written once (content-addressed); removed again if the transaction fails.
    const written: string[] = [];
    const data = this.d.config.paths.data;
    const ext = row.format === "epub" ? "epub" : "txt";
    const sourceRel = path.posix.join("books", bookId, cv, `source.${ext}`);
    let profileChanged = false;
    const versionExists =
      db.prepare(`SELECT 1 FROM content_versions WHERE book_id = ? AND id = ?`).get(bookId, cv) !== undefined;
    const room = this.room.claim();
    const files = 1 + built.assets.length + (sourceCover?.sizes.length ?? 0);
    try {
      if ((await room.extend(bytes, { files })) === null) throw diskFull();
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
      for (const c of sourceCover?.sizes ?? []) {
        const rel = coverFile(bookId, sourceCover!.id, c.size);
        if (existsSync(path.join(data, rel))) continue;
        await mkdir(path.join(data, "books", bookId, "covers"), { recursive: true });
        await copyFile(path.join(this.dir(id), "covers", `${c.size}.jpg`), path.join(data, rel + ".partial"));
        await rename(path.join(data, rel + ".partial"), path.join(data, rel));
        written.push(rel);
      }

      transaction(db, () => {
        const cur = this.row(id)!;
        if (cur.status !== "awaiting-confirmation" || cur.report_revision !== revision) {
          throw refused(409, "import.stale-revision", "The report has changed", "Reload the report and try again.");
        }
        checkAllowed(bytes);
        if (!prev) {
          db.prepare(
            `INSERT INTO books (id, owner_user_id, created_at, title, language, identifiers, current_content_version, status, well_known)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          ).run(
            bookId,
            userId,
            now,
            (choices.title ?? raw.metadata.title ?? row.file_name).slice(0, 500),
            raw.metadata.language ?? null,
            JSON.stringify(raw.metadata.identifiers),
            cv,
            // Public-domain books and samples are ones a model may have read (FIC-9); uploads are not assumed to be.
            options.preset ? 1 : 0,
          );
          const shelf = options.visibility === "private" ? personalShelfId(db, userId) : libraryShelfId(db);
          db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_by, added_at) VALUES (?, ?, ?, ?)`).run(
            bookId,
            shelf,
            userId,
            now,
          );
        }
        // Metadata, rights, profile and cover: the book record, never the content version (LIB-33).
        writeMetadata(db, this.d, bookId, { ...book.meta, title: book.meta.title.slice(0, 500) }, book.provenance);
        db.prepare(
          `UPDATE books SET rights_label = ?, rights_source = ?, rights_source_id = ?, rights_note = ? WHERE id = ?`,
        ).run(
          book.rights.label,
          book.rights.source ?? null,
          book.rights.sourceId ?? null,
          book.rights.note ?? null,
          bookId,
        );
        const priorProfile = db.prepare(`SELECT profile_id FROM book_profiles WHERE book_id = ?`).get(bookId) as
          { profile_id: string | null } | undefined;
        // A re-import keeps the confirmed profile unless the preflight changed it.
        if (!priorProfile || choices.book?.profile) {
          writeProfile(db, bookId, {
            ...book.profile,
            confidence: book.proposal.confidence,
            signals: book.proposal.signals,
            // Confirming the report confirms the profile in it (WEB-15); server-made imports leave it unconfirmed.
            confirmedBy: options.preset ? null : userId,
            at: now,
          });
        }
        if (priorProfile && priorProfile.profile_id !== book.profile.profileId) profileChanged = true;
        if (writeCover) {
          if (sourceCover) {
            for (const c of sourceCover.sizes) {
              db.prepare(
                `INSERT OR IGNORE INTO book_covers (book_id, cover_id, kind, size, media_type, width, height, bytes, file)
                 VALUES (?, ?, 'source', ?, ?, ?, ?, ?, ?)`,
              ).run(
                bookId,
                sourceCover.id,
                c.size,
                c.mediaType,
                c.width,
                c.height,
                c.bytes,
                coverFile(bookId, sourceCover.id, c.size),
              );
            }
            db.prepare(`UPDATE books SET cover_kind = 'source', cover_id = ? WHERE id = ?`).run(sourceCover.id, bookId);
          } else {
            db.prepare(`UPDATE books SET cover_kind = 'generated', cover_id = NULL WHERE id = ?`).run(bookId);
          }
        }
        if (!versionExists) this.insertVersion(bookId, built, raw, row, kept, sourceRel, prev?.version ?? null, now);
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
        const source = options.preset?.provenance;
        if (source && !prev) {
          db.prepare(
            `INSERT OR REPLACE INTO book_sources (book_id, source, source_book_id, source_url, edition, retrieved_at,
               treatment, removed, imported_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            bookId,
            source.source,
            source.sourceBookId,
            source.sourceUrl,
            source.edition,
            source.retrievedAt,
            source.treatment,
            JSON.stringify(source.removed),
            userId,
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
          db.prepare(`SELECT 1 FROM assets WHERE file = ?`).get(rel) !== undefined ||
          db.prepare(`SELECT 1 FROM book_covers WHERE file = ?`).get(rel) !== undefined;
        if (!used) await rm(path.join(data, rel), { force: true });
      }
      throw e;
    } finally {
      room.release();
    }
    await rm(this.dir(id), { recursive: true, force: true });
    if (prev) {
      // Running jobs for the old version are cancelled and facets with changed text become stale here
      // once jobs and facets exist (ingestion, M15).
      if (prev.version !== cv) this.d.events.emit("book.contentVersionChanged", { bookId, from: prev.version, to: cv });
    } else {
      this.d.events.emit("book.ready", { bookId, contentVersion: cv });
    }
    if (profileChanged) this.d.events.emit("book.profileChanged", { bookId, profileId: book.profile.profileId });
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
      this.sourceIdentity(raw, row),
      sourceRel,
      JSON.stringify(textChoices(choices)),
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
    const insUnit = db.prepare(
      `INSERT INTO units (book_id, content_version, id, kind, label, ordinal, start_seq, end_seq, confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const seqOf = new Map(built.blocks.map((b) => [b.id, b.seq]));
    built.units.forEach((u, i) =>
      insUnit.run(
        bookId,
        cv,
        u.id,
        u.kind,
        u.label ?? null,
        i,
        seqOf.get(u.startBlockId)!,
        seqOf.get(u.endBlockId)!,
        null,
      ),
    );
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
    if (this.checking?.id === id) this.checking.stop.abort();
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
    const size = (await stat(src)).size;
    try {
      await this.withRoom(size, () => copyFile(src, path.join(this.dir(id), "source")));
    } catch (e) {
      await rm(this.dir(id), { recursive: true, force: true });
      throw e;
    }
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

  /** Expire unconfirmed imports and remove their files (LIB-27). Returns how many expired. Runs in the confirm queue, so it never removes files a confirm is reading. */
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
    await this.sweepStaging();
    return expired;
  }

  /** Remove staged files no open import names: an upload cut off by a crash, or a deleted book's re-import. */
  private async sweepStaging(): Promise<void> {
    for (const id of await readdir(this.stagingRoot).catch(() => [])) {
      const status = this.row(id)?.status;
      if (status && ACTIVE.includes(status)) continue;
      const made = await stat(this.dir(id)).catch(() => undefined);
      if (!made || this.d.clock.now().getTime() - made.mtimeMs < STAGING_MAX_AGE_MS) continue;
      await rm(this.dir(id), { recursive: true, force: true });
    }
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
    // The report of a re-import describes the book's text and readers' notes: only while they can open it.
    const visible = !r.target_book_id || canAccess(this.d.db, r.requested_by, r.target_book_id);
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
      report:
        visible && r.status === "awaiting-confirmation" && r.report ? (JSON.parse(r.report) as PreflightReport) : null,
      result:
        r.result_book_id && r.result_content_version
          ? { bookId: r.result_book_id, contentVersion: r.result_content_version }
          : null,
    };
  }
}

/** Merge preflight edits into choices. Unknown shapes are a validation error. */
export function mergeChoices(
  base: PreflightChoices,
  edits: unknown,
  role: "admin" | "member" | "supervised" = "member",
): PreflightChoices {
  const bad = (p: string): ProblemError => problems.validation([{ path: p, code: "invalid" }]);
  if (!edits || typeof edits !== "object" || Array.isArray(edits)) throw bad("edits");
  const e = edits as Record<string, unknown>;
  const out: PreflightChoices = { ...base, sections: { ...base.sections }, splits: [...base.splits] };
  for (const k of Object.keys(e))
    if (!["title", "sections", "splits", "units", "metadata", "cover", "rights", "profile"].includes(k))
      throw bad(`edits.${k}`);
  const book: BookChoices = { ...(base.book ?? {}) };
  if (e["metadata"] !== undefined) {
    const edit = parseMetadataEdit(e["metadata"], "edits.metadata");
    // The title has one home in the choices, because it is also the canonical text's fallback title.
    if (edit.title !== undefined) out.title = edit.title;
    delete edit.title;
    book.metadata = { ...(book.metadata ?? {}), ...edit };
  }
  if (e["cover"] !== undefined) {
    // `keep` drops an earlier choice, so a re-import leaves the book's cover as it is.
    if (e["cover"] === "keep") delete book.cover;
    else if (e["cover"] === "source" || e["cover"] === "generated") book.cover = e["cover"];
    else throw bad("edits.cover");
  }
  if (e["rights"] !== undefined) book.rights = parseRights(e["rights"], role, "edits.rights");
  if (e["profile"] !== undefined) book.profile = parseProfileChoice(e["profile"], "edits.profile");
  if (Object.keys(book).length) out.book = book;
  else delete out.book;
  if (e["title"] !== undefined) {
    if (typeof e["title"] !== "string" || !e["title"].trim() || e["title"].length > 500) throw bad("edits.title");
    out.title = e["title"].trim();
  }
  if (e["splits"] !== undefined) {
    if (!Array.isArray(e["splits"]) || e["splits"].some((x) => typeof x !== "string")) throw bad("edits.splits");
    out.splits = [...new Set(e["splits"] as string[])];
    // A section that a removed split had made is gone, and its choices with it.
    const gone = base.splits.filter((k) => !out.splits.includes(k));
    out.sections = Object.fromEntries(
      Object.entries(out.sections).filter(([key]) => !gone.some((k) => key.endsWith(`@${k}`))),
    );
  }
  if (e["units"] !== undefined) {
    // Accept or reject the detected units, or replace their starts with raw block keys (LIB-23).
    const u = e["units"];
    if (u === null) delete out.units;
    else {
      if (!u || typeof u !== "object" || Array.isArray(u)) throw bad("edits.units");
      const next: NonNullable<PreflightChoices["units"]> = {};
      for (const [f, x] of Object.entries(u as Record<string, unknown>)) {
        if (f === "accept" && typeof x === "boolean") next.accept = x;
        else if (f === "starts" && Array.isArray(x) && x.every((k) => typeof k === "string") && x.length <= 20_000)
          next.starts = [...new Set(x as string[])];
        else throw bad(`edits.units.${f}`);
      }
      out.units = next;
    }
  }
  if (e["sections"] !== undefined) {
    const s = e["sections"];
    if (!s || typeof s !== "object" || Array.isArray(s)) throw bad("edits.sections");
    for (const [key, v] of Object.entries(s as Record<string, unknown>)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`edits.sections.${key}`);
      const c: PreflightChoices["sections"][string] = { ...(out.sections[key] ?? {}) };
      for (const [f, x] of Object.entries(v as Record<string, unknown>)) {
        if (f === "role" && (x === null || typeof x === "string")) {
          delete c.settled;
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

/** The choices that shape canonical text, kept with the content version; book-record choices are not. */
export function textChoices(c: PreflightChoices): PreflightChoices {
  const { book: _book, ...text } = c;
  void _book;
  return text;
}

export function coverFile(bookId: string, coverId: string, size: string): string {
  return path.posix.join("books", bookId, "covers", `${coverId}-${size}.jpg`);
}

/** Write a book's profile (data model §3): the resolved facet set, policy and detection result. */
export function writeProfile(
  db: DatabaseSync,
  bookId: string,
  p: {
    profileId: string | null;
    facets: string[];
    policy: BoundaryPolicy;
    confidence: number;
    signals: unknown;
    confirmedBy: string | null;
    at: string;
  },
): void {
  db.prepare(
    `INSERT INTO book_profiles (book_id, profile_id, facets, policy, confidence, signals, confirmed_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (book_id) DO UPDATE SET profile_id = excluded.profile_id, facets = excluded.facets,
       policy = excluded.policy, confidence = excluded.confidence, signals = excluded.signals,
       confirmed_by = excluded.confirmed_by, updated_at = excluded.updated_at`,
  ).run(
    bookId,
    p.profileId,
    JSON.stringify(p.facets),
    p.policy,
    p.confidence,
    JSON.stringify(p.signals),
    p.confirmedBy,
    p.at,
  );
}

/** Who a contributor is, whatever order the name is written in: folded words, sorted. */
function personKey(name: string): string {
  return nameKey(name.replace(/\([^)]*\)/g, " "))
    .split(" ")
    .filter(Boolean)
    .sort()
    .join(" ");
}

/**
 * Fill what a source's catalogue record knows and the file does not. Contributors merge by role and
 * person: a file contributor the record also names takes the record's reading-order name and sort name;
 * file contributors the record does not name stay; record contributors the file lacks (a translator, an
 * editor) are added after them. The summary is used when the file has none, the record's subject headings
 * follow the file's, and its language fills a gap. Each field it changes is marked as from the importer
 * (LIB-31); the reader's own edits are applied after this and still win.
 */
export function mergeSourceMetadata(
  md: { meta: BookMetadata; provenance: Provenance },
  src: SourceMetadata,
): { meta: BookMetadata; provenance: Provenance } {
  const meta = { ...md.meta };
  const provenance = { ...md.provenance };
  const mark = (f: keyof Provenance): void => void (provenance[f] = { kind: "importer" });
  if (src.contributors.length > 0) {
    const fromRecord = new Map<string, SourceMetadata["contributors"][number]>();
    for (const c of src.contributors) {
      for (const k of [personKey(c.name), personKey(c.sortName)]) fromRecord.set(`${c.role}:${k}`, c);
    }
    const used = new Set<SourceMetadata["contributors"][number]>();
    const merged = meta.contributors.map((c) => {
      const hit = [c.name, c.sortName ?? ""]
        .filter(Boolean)
        .map((n) => fromRecord.get(`${c.role}:${personKey(n)}`))
        .find((x) => x !== undefined && !used.has(x));
      if (!hit) return { ...c };
      used.add(hit);
      return { name: hit.name, role: c.role, sortName: hit.sortName };
    });
    for (const c of src.contributors) if (!used.has(c)) merged.push({ ...c });
    const next = merged.slice(0, 50);
    if (JSON.stringify(next) !== JSON.stringify(meta.contributors)) {
      meta.contributors = next;
      mark("contributors");
    }
  }
  if (!meta.description && src.description) {
    meta.description = src.description.slice(0, 5000);
    mark("description");
  }
  const known = new Set(meta.subjects.map((x) => x.toLowerCase()));
  const extra = src.subjects.filter((x) => !known.has(x.toLowerCase()));
  if (extra.length > 0) {
    meta.subjects = [...meta.subjects, ...extra].slice(0, 50);
    mark("subjects");
  }
  if (!meta.language && src.language) {
    meta.language = src.language;
    mark("language");
  }
  return { meta, provenance };
}

/** A rights label from a request: `public-domain` is set only by an admin or an importer (LIB-34). */
export function parseRights(input: unknown, role: string, at: string): RightsChoice {
  const bad = (p: string): ProblemError => problems.validation([{ path: `${at}${p}`, code: "invalid" }]);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("");
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["label", "source", "sourceId", "note"].includes(k)) throw bad(`.${k}`);
  if (o["label"] !== "user-supplied" && o["label"] !== "public-domain") throw bad(".label");
  if (o["label"] === "public-domain" && role !== "admin")
    throw new ProblemError(
      403,
      "book.rights-not-allowed",
      "Not allowed",
      "Only an admin can label a book public domain.",
    );
  const r: RightsChoice = { label: o["label"] };
  for (const f of ["source", "sourceId", "note"] as const) {
    const v = o[f];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || v.length > 500) throw bad(`.${f}`);
    r[f] = v.trim();
  }
  return r;
}

/** A profile choice from a request: a registered profile or none, and optionally a policy. */
export function parseProfileChoice(input: unknown, at: string): NonNullable<BookChoices["profile"]> {
  const bad = (p: string): ProblemError => problems.validation([{ path: `${at}${p}`, code: "invalid" }]);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("");
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["profileId", "policy"].includes(k)) throw bad(`.${k}`);
  const id = o["profileId"];
  if (id !== null && (typeof id !== "string" || !getProfile(id))) throw bad(".profileId");
  const policy = o["policy"];
  if (policy !== undefined && policy !== "progressive" && policy !== "per-unit" && policy !== "open")
    throw bad(".policy");
  return policy === undefined ? { profileId: id } : { profileId: id, policy };
}

async function fileSha256(p: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(p)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** The report's unit list: each unit with the raw key of its first block (to edit starts) and an opening. */
function unitList(built: CanonicalBook): PreflightReport["structure"]["list"] {
  const byId = new Map(built.blocks.map((b) => [b.id, b]));
  const keyOf = new Map(built.rawKeys);
  return built.units.map((u) => {
    const a = byId.get(u.startBlockId)!;
    const z = byId.get(u.endBlockId)!;
    return {
      startKey: keyOf.get(a.id) ?? "",
      kind: u.kind,
      label: u.label ?? null,
      startSeq: a.seq,
      endSeq: z.seq,
      text: a.text.slice(0, 80),
    };
  });
}

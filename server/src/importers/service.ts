// SPDX-License-Identifier: AGPL-3.0-only
// Public-domain importers (LIB §4.9, D10, C3): which sources are enabled, each source's cached catalogue
// and its search, and fetch jobs that hand a book to the normal import pipeline with the rights label and
// provenance.
//
// - Off by default; an admin enables each source (LIB-53, SRV-45).
// - The catalogue is refreshed only when an admin asks (LIB-54) and kept as a file, a regenerable cache.
// - Fetches run as jobs, one at a time, through a rate-limited client that caches downloads (LIB-54).
// - A fetched book becomes an ordinary import: the same preflight, or confirmed by itself when an admin
//   allows that and the report is confident (LIB-26).
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { accessibleBookSql } from "../access/books.ts";
import type { Clock, Ids } from "../determinism.ts";
import { uuid7 } from "../determinism.ts";
import { encodeCursor, type Page, type PageRequest } from "../http/pagination.ts";
import { ProblemError } from "../http/problem.ts";
import type { ImportService } from "../library/imports.ts";
import type { Logger } from "../log/logger.ts";
import type { Settings } from "../settings.ts";
import type { CatalogEntry, ImporterAdapter } from "./adapter.ts";
import { ImporterRefusal } from "./adapter.ts";
import { SourceClient, SourceError, type Transport } from "./http.ts";

/** Downloads are reused for this long (LIB-54). */
const DOWNLOAD_CACHE_MS = 7 * 86_400_000;

type SettingKey = "importers.gutenberg.enabled";
const enabledKey: Record<string, SettingKey> = { gutenberg: "importers.gutenberg.enabled" };

export interface SourceView {
  id: string;
  displayName: string;
  enabled: boolean;
  terms: { url: string; checked: string; summary: string };
  access: string;
  minRequestIntervalMs: number;
  boilerplate: string;
  rightsNote: string;
  catalog: { entries: number; refreshedAt: string | null; refreshing: boolean; lastError: string | null };
}

export interface CatalogItem extends CatalogEntry {
  /** A book from this source is already in a library the user can see (LIB-7: same source id). */
  bookId: string | null;
}

export type JobStatus = "queued" | "fetching" | "imported" | "failed";

export interface JobView {
  id: string;
  source: string;
  sourceBookId: string;
  title: string | null;
  status: JobStatus;
  visibility: "library" | "private";
  importId: string | null;
  error: { code: string; message: string } | null;
  existingBookId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface JobRow {
  id: string;
  source: string;
  source_book_id: string;
  requested_by: string;
  visibility: "library" | "private";
  status: JobStatus;
  import_id: string | null;
  error_code: string | null;
  error_message: string | null;
  existing_book_id: string | null;
  created_at: string;
  updated_at: string;
}

interface Catalog {
  refreshedAt: string;
  entries: CatalogEntry[];
  /** Folded search text per entry, built on load. */
  folded: string[];
}

export interface ImporterServiceDeps {
  db: DatabaseSync;
  dataDir: string;
  clock: Clock;
  ids: Ids;
  log: Logger;
  settings: Settings;
  imports: ImportService;
  adapters: ImporterAdapter[];
  /** Replaces network access (tests). */
  transport: Transport;
  /** Replaces waiting between requests (tests). */
  sleep?: (ms: number) => Promise<void>;
}

/** Case- and diacritic-insensitive text for search (as LIB-62). */
export function fold(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const notFound = (): ProblemError => new ProblemError(404, "importer.not-found", "No such importer");

export class ImporterService {
  private readonly d: ImporterServiceDeps;
  private readonly clients = new Map<string, SourceClient>();
  private readonly catalogs = new Map<string, Catalog | null>();
  private readonly refreshState = new Map<string, { refreshing: boolean; lastError: string | null }>();
  private refreshes: Promise<unknown> = Promise.resolve();
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(d: ImporterServiceDeps) {
    this.d = d;
    for (const a of d.adapters) {
      this.clients.set(
        a.id,
        new SourceClient({
          transport: d.transport,
          minIntervalMs: a.minRequestIntervalMs,
          ...(d.sleep ? { sleep: d.sleep } : {}),
          cache: { dir: path.join(this.dir(a.id), "downloads"), maxAgeMs: DOWNLOAD_CACHE_MS },
        }),
      );
    }
  }

  private dir(source: string): string {
    return path.join(this.d.dataDir, "importers", source);
  }

  private adapter(source: string): ImporterAdapter {
    const a = this.d.adapters.find((x) => x.id === source);
    if (!a) throw notFound();
    return a;
  }

  enabled(source: string): boolean {
    const key = enabledKey[source];
    return key ? this.d.settings.get(key) : false;
  }

  /** Re-queue fetches interrupted by a restart (RL4). */
  resume(): void {
    const rows = this.d.db
      .prepare(`SELECT id FROM importer_jobs WHERE status IN ('queued', 'fetching') ORDER BY created_at`)
      .all() as { id: string }[];
    for (const r of rows) this.enqueue(r.id);
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.queue;
    await this.refreshes;
  }

  /** Wait until queued fetches and catalogue refreshes have finished (tests). */
  async idle(): Promise<void> {
    await this.refreshes;
    await this.queue;
  }

  // ---- Sources and settings ----

  list(): SourceView[] {
    return this.d.adapters.map((a) => this.view(a));
  }

  get(source: string): SourceView {
    return this.view(this.adapter(source));
  }

  private view(a: ImporterAdapter): SourceView {
    const cat = this.catalogMeta(a.id);
    const st = this.refreshState.get(a.id) ?? { refreshing: false, lastError: null };
    return {
      id: a.id,
      displayName: a.displayName,
      enabled: this.enabled(a.id),
      terms: { ...a.terms },
      access: a.access,
      minRequestIntervalMs: a.minRequestIntervalMs,
      boilerplate: a.boilerplate,
      rightsNote: a.rightsNote,
      catalog: { ...cat, ...st },
    };
  }

  setEnabled(source: string, enabled: boolean, by: string): void {
    const key = enabledKey[this.adapter(source).id];
    if (!key) throw notFound();
    this.d.settings.set(key, enabled, by);
  }

  /** For members: an enabled source, or 404 as if it did not exist. */
  private enabledAdapter(source: string): ImporterAdapter {
    const a = this.adapter(source);
    if (!this.enabled(a.id))
      throw new ProblemError(409, "importer.disabled", "This source is not enabled", "An admin can enable it.");
    return a;
  }

  // ---- Catalogue ----

  private catalogFile(source: string): string {
    return path.join(this.dir(source), "catalog.json");
  }

  /** The catalogue's size and date, from a small file beside it, so the catalogue loads only for a search. */
  private catalogMeta(source: string): { entries: number; refreshedAt: string | null } {
    return this.metaCache.get(source) ?? { entries: 0, refreshedAt: null };
  }

  private readonly metaCache = new Map<string, { entries: number; refreshedAt: string }>();

  /** Load the cached catalogue file once. */
  private async catalog(source: string): Promise<Catalog | null> {
    if (this.catalogs.has(source)) return this.catalogs.get(source)!;
    const file = this.catalogFile(source);
    let cat: Catalog | null = null;
    if (existsSync(file)) {
      const parsed = JSON.parse(await readFile(file, "utf8")) as { refreshedAt: string; entries: CatalogEntry[] };
      cat = { ...parsed, folded: parsed.entries.map(searchText) };
    }
    this.catalogs.set(source, cat);
    return cat;
  }

  /** Read every cached catalogue's summary at start; the catalogues themselves load on first search. */
  async loadCatalogs(): Promise<void> {
    for (const a of this.d.adapters) {
      const file = path.join(this.dir(a.id), "catalog.meta.json");
      if (!existsSync(file)) continue;
      try {
        this.metaCache.set(a.id, JSON.parse(await readFile(file, "utf8")) as { entries: number; refreshedAt: string });
      } catch (e) {
        this.d.log.warn("importer catalogue summary unreadable", { source: a.id, error: (e as Error).message });
      }
    }
  }

  /** Start a refresh of a source's catalogue (on demand only, LIB-54). */
  refresh(source: string): SourceView {
    const a = this.adapter(source);
    const st = this.refreshState.get(a.id);
    if (st?.refreshing)
      throw new ProblemError(409, "importer.refreshing", "The catalogue is already being refreshed", "");
    this.refreshState.set(a.id, { refreshing: true, lastError: null });
    const run = (async () => {
      try {
        const entries = await a.readCatalog(this.clients.get(a.id)!);
        if (entries.length === 0) throw new SourceError("the catalogue file has no entries");
        const refreshedAt = this.d.clock.now().toISOString();
        await mkdir(this.dir(a.id), { recursive: true });
        const file = this.catalogFile(a.id);
        await writeFile(file + ".partial", JSON.stringify({ refreshedAt, entries }));
        await rename(file + ".partial", file);
        await writeFile(
          path.join(this.dir(a.id), "catalog.meta.json"),
          JSON.stringify({ entries: entries.length, refreshedAt }),
        );
        this.catalogs.set(a.id, { refreshedAt, entries, folded: entries.map(searchText) });
        this.metaCache.set(a.id, { entries: entries.length, refreshedAt });
        this.refreshState.set(a.id, { refreshing: false, lastError: null });
        await this.purgeDownloads(a.id);
        this.d.log.info("importer catalogue refreshed", { source: a.id, entries: entries.length });
      } catch (e) {
        const message = (e as Error).message;
        this.refreshState.set(a.id, { refreshing: false, lastError: message.slice(0, 300) });
        this.d.log.warn("importer catalogue refresh failed", { source: a.id, error: message });
      }
    })();
    this.refreshes = Promise.all([this.refreshes, run]);
    return this.view(a);
  }

  /** Remove cached downloads past their age. */
  private async purgeDownloads(source: string): Promise<void> {
    const dir = path.join(this.dir(source), "downloads");
    if (!existsSync(dir)) return;
    const now = Date.now();
    for (const name of await readdir(dir)) {
      const p = path.join(dir, name);
      const s = await stat(p).catch(() => null);
      if (s && now - s.mtimeMs > DOWNLOAD_CACHE_MS) await rm(p, { force: true });
    }
  }

  private excluded(source: string): Set<string> {
    return new Set(
      (
        this.d.db.prepare(`SELECT source_book_id FROM importer_exclusions WHERE source = ?`).all(source) as {
          source_book_id: string;
        }[]
      ).map((r) => r.source_book_id),
    );
  }

  /** Search the cached catalogue: every word must match; a number also matches the source id. */
  async search(
    source: string,
    userId: string,
    q: string,
    page: PageRequest<{ o: number }>,
  ): Promise<Page<CatalogItem> & { total: number }> {
    const a = this.enabledAdapter(source);
    const cat = await this.catalog(a.id);
    if (!cat)
      throw new ProblemError(
        409,
        "importer.no-catalogue",
        "The catalogue has not been downloaded yet",
        "An admin can refresh it.",
      );
    const words = fold(q).split(" ").filter(Boolean);
    const excluded = this.excluded(a.id);
    const hits: number[] = [];
    for (let i = 0; i < cat.entries.length; i++) {
      const e = cat.entries[i]!;
      if (excluded.has(e.id)) continue;
      const t = cat.folded[i]!;
      if (words.every((w) => (/^#?\d+$/.test(w) && e.id === w.replace("#", "")) || t.includes(w))) hits.push(i);
    }
    // Exact id matches first, then titles that are just what was typed, then title order.
    const idWord = words.find((w) => /^#?\d+$/.test(w))?.replace("#", "");
    const wanted = titleKey(q);
    const exact = new Set(wanted ? hits.filter((i) => titleKey(cat.entries[i]!.title) === wanted) : []);
    hits.sort((x, y) => {
      const ex = cat.entries[x]!;
      const ey = cat.entries[y]!;
      if (idWord && (ex.id === idWord) !== (ey.id === idWord)) return ex.id === idWord ? -1 : 1;
      if (exact.has(x) !== exact.has(y)) return exact.has(x) ? -1 : 1;
      return ex.title.localeCompare(ey.title) || Number(ex.id) - Number(ey.id);
    });
    const start = page.cursor?.o ?? 0;
    const slice = hits.slice(start, start + page.limit).map((i) => cat.entries[i]!);
    const books = this.booksFor(
      a.id,
      userId,
      slice.map((e) => e.id),
    );
    return {
      items: slice.map((e) => ({ ...e, bookId: books.get(e.id) ?? null })),
      nextCursor: start + page.limit < hits.length ? encodeCursor({ o: start + page.limit }) : null,
      total: hits.length,
    };
  }

  /** Books from this source the user can open, by source id. */
  private booksFor(source: string, userId: string, ids: string[]): Map<string, string> {
    if (ids.length === 0) return new Map();
    const rows = this.d.db
      .prepare(
        `SELECT s.source_book_id AS sid, b.id FROM book_sources s JOIN books b ON b.id = s.book_id
         WHERE s.source = ? AND b.status = 'ready' AND s.source_book_id IN (${ids.map(() => "?").join(",")})
           AND ${accessibleBookSql("b")}
         ORDER BY b.created_at`,
      )
      .all(source, ...ids, userId, userId) as { sid: string; id: string }[];
    const out = new Map<string, string>();
    for (const r of rows) if (!out.has(r.sid)) out.set(r.sid, r.id);
    return out;
  }

  // ---- Jobs ----

  async startJob(opts: {
    source: string;
    sourceBookId: unknown;
    userId: string;
    role: "admin" | "member" | "supervised";
    visibility: "library" | "private";
  }): Promise<JobView> {
    const a = this.enabledAdapter(opts.source);
    if (opts.role === "supervised")
      throw new ProblemError(403, "import.forbidden", "Not allowed", "Supervised readers cannot add books yet.");
    const id = typeof opts.sourceBookId === "string" ? opts.sourceBookId.trim() : "";
    const cat = await this.catalog(a.id);
    const entry = cat?.entries.find((e) => e.id === id);
    if (!entry)
      throw new ProblemError(
        404,
        "importer.book-not-found",
        "No such book in the catalogue",
        "Refresh or search again.",
      );
    if (this.excluded(a.id).has(id))
      throw new ProblemError(
        422,
        "importer.excluded",
        "This book is excluded",
        "The source marks it as copyrighted or does not mark it as public domain in the US.",
      );
    const now = this.d.clock.now();
    const jobId = uuid7(this.d.ids, now);
    this.d.db
      .prepare(
        `INSERT INTO importer_jobs (id, source, source_book_id, requested_by, visibility, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(jobId, a.id, id, opts.userId, opts.visibility, now.toISOString(), now.toISOString());
    this.enqueue(jobId);
    return this.job(jobId, opts.userId);
  }

  job(jobId: string, userId: string): JobView {
    const r = this.d.db.prepare(`SELECT * FROM importer_jobs WHERE id = ? AND requested_by = ?`).get(jobId, userId) as
      JobRow | undefined;
    if (!r) throw new ProblemError(404, "importer.job-not-found", "No such importer job");
    const title = this.catalogs.get(r.source)?.entries.find((e) => e.id === r.source_book_id)?.title ?? null;
    return {
      id: r.id,
      source: r.source,
      sourceBookId: r.source_book_id,
      title,
      status: r.status,
      visibility: r.visibility,
      importId: r.import_id,
      error: r.error_code ? { code: r.error_code, message: r.error_message ?? "" } : null,
      existingBookId: r.existing_book_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private enqueue(jobId: string): void {
    this.queue = this.queue
      .then(() => this.run(jobId))
      .catch((e: unknown) => this.d.log.error("importer job failed", { jobId, error: e as Error }));
  }

  private set(
    jobId: string,
    fields: Partial<Pick<JobRow, "status" | "import_id" | "error_code" | "error_message" | "existing_book_id">>,
  ): void {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    this.d.db
      .prepare(`UPDATE importer_jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => fields[k] ?? null), this.d.clock.now().toISOString(), jobId);
  }

  private async run(jobId: string): Promise<void> {
    if (this.closed) return;
    const r = this.d.db.prepare(`SELECT * FROM importer_jobs WHERE id = ?`).get(jobId) as JobRow | undefined;
    if (!r || (r.status !== "queued" && r.status !== "fetching")) return;
    // The import was already created (it records itself on the job in the same transaction).
    if (r.import_id) return this.set(jobId, { status: "imported" });
    const a = this.d.adapters.find((x) => x.id === r.source);
    if (!a)
      return this.set(jobId, { status: "failed", error_code: "importer.not-found", error_message: "Unknown source." });
    const role = (
      this.d.db.prepare(`SELECT role FROM users WHERE id = ?`).get(r.requested_by) as { role: string } | undefined
    )?.role as "admin" | "member" | "supervised" | undefined;
    if (!role) return this.set(jobId, { status: "failed", error_code: "importer.failed", error_message: "No user." });
    this.set(jobId, { status: "fetching" });
    try {
      const fetched = await a.fetchBook(this.clients.get(a.id)!, r.source_book_id);
      const retrievedAt = this.d.clock.now().toISOString();
      const staged = await this.d.imports.receive(
        (async function* () {
          yield fetched.bytes;
        })(),
      );
      const rec = await this.d.imports.start({
        staged,
        userId: r.requested_by,
        role,
        fileName: fetched.fileName,
        options: {
          visibility: r.visibility,
          allowDuplicate: false,
          autoConfirm: this.d.settings.get("importers.autoConfirm"),
          importerJobId: jobId,
          preset: {
            rights: { label: "public-domain", source: a.displayName, sourceId: r.source_book_id, note: a.rightsNote },
            identifiers: fetched.identifiers,
            ...(fetched.metadata ? { metadata: fetched.metadata } : {}),
            provenance: {
              source: a.id,
              sourceBookId: r.source_book_id,
              sourceUrl: fetched.provenance.sourceUrl,
              edition: fetched.provenance.edition,
              retrievedAt,
              treatment: fetched.provenance.treatment,
              removed: fetched.provenance.removed,
            },
          },
        },
      });
      this.set(jobId, { status: "imported", import_id: rec.id });
      this.d.log.info("importer job fetched", { jobId, source: a.id, importId: rec.id });
    } catch (e) {
      if (e instanceof ImporterRefusal) {
        if (e.code === "importer.excluded") {
          this.d.db
            .prepare(
              `INSERT OR IGNORE INTO importer_exclusions (source, source_book_id, reason, found_at) VALUES (?, ?, ?, ?)`,
            )
            .run(a.id, r.source_book_id, e.message, this.d.clock.now().toISOString());
        }
        this.set(jobId, { status: "failed", error_code: e.code, error_message: e.message });
      } else if (e instanceof ProblemError) {
        const existing = (e.extensions as { bookId?: string } | undefined)?.bookId ?? null;
        this.set(jobId, {
          status: "failed",
          error_code: e.code,
          error_message: e.detail || e.title,
          existing_book_id: existing,
        });
      } else if (e instanceof SourceError) {
        this.set(jobId, { status: "failed", error_code: "importer.source-failed", error_message: e.message });
      } else {
        this.set(jobId, { status: "failed", error_code: "importer.failed", error_message: "The fetch failed." });
        throw e;
      }
    }
  }
}

/** A title for telling whether a search names it exactly: folded, without punctuation or a leading article. */
function titleKey(s: string): string {
  return fold(s.replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")).replace(/^(?:the|an?) (?=.)/, "");
}

function searchText(e: CatalogEntry): string {
  return fold(`${e.title} ${e.authors} ${e.subjects}`);
}

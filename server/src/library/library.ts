// SPDX-License-Identifier: AGPL-3.0-only
// The Library API (LIB §6.5): book views, browsing and search (LIB-61, LIB-62), metadata and rights
// edits (LIB-28 to LIB-34), covers (LIB-32), profiles (`updateBookProfile`), deleting a book (LIB-39,
// SRV-42) and downloading its source (LIB-40), contributors (LIB-30), storage (SRV-40) and notices.
//
// Every read is filtered by the one access rule (SRV-37, P2): a private book never appears in another
// user's list or search (LIB-I8), and admins see only its size and owner in the storage view (LIB-36).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { accessibleBookSql, bookUsersWithData } from "../access/books.ts";
import type { BackupService } from "../backups/service.ts";
import { transaction } from "../db/database.ts";
import { type Clock, type Ids, uuid7 } from "../determinism.ts";
import { encodeCursor, type PageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { Logger } from "../log/logger.ts";
import type { Settings } from "../settings.ts";
import { CoverQueueFullError, makeCoverInWorker } from "./cover-worker.ts";
import { type CoverResult, generatedCoverSvg } from "./covers.ts";
import { coverFile, type LibraryEvents, parseProfileChoice, parseRights, writeProfile } from "./imports.ts";
import {
  applyEdit,
  type BookMetadata,
  fold,
  nameKey,
  parseMetadataEdit,
  type Provenance,
  readMetadata,
  refreshSearchText,
  storedClassification,
  writeMetadata,
} from "./metadata.ts";
import { type BoundaryPolicy, getProfile, resolveProfile } from "./profiles.ts";
import { bookStorage, diskSpace, PRIVATE_SQL } from "./storage.ts";
import type { CoverSize, RightsChoice } from "./types.ts";
import { combine } from "../policy/classification.ts";

export type Role = "admin" | "member" | "supervised";

export interface BookView extends Omit<BookMetadata, "contributors"> {
  id: string;
  contributors: { id: string; name: string; sortName: string; role: string }[];
  provenance: Provenance;
  rights: RightsChoice;
  /** A model may remember this book whatever it is given, so readers are told once (FIC-9, D19). */
  wellKnown: boolean;
  /** Where an importer fetched the book from and what it removed (LIB-55); null for uploads. */
  importedFrom: {
    source: string;
    sourceBookId: string;
    sourceUrl: string;
    edition: string;
    retrievedAt: string;
    treatment: "stripped" | "unchanged";
    removed: string[];
  } | null;
  cover: { kind: "source" | "upload" | "generated"; url: string; hasSourceCover: boolean };
  profile: {
    profileId: string | null;
    label: string | null;
    facets: string[];
    policy: BoundaryPolicy;
    confidence: number;
    confirmed: boolean;
  };
  /** Capability tier (data model §3): every book is `readable`, `searchable` once its passages are embedded (M10); `full` arrives with M15. */
  capability: { tier: "readable" | "searchable" | "full"; facets: Record<string, string> };
  contentVersion: string | null;
  sourceFormat: string | null;
  createdAt: string;
  updatedAt: string | null;
  revision: number;
  /** The caller's own progress in their current pass (M08); null until their frontier first moves. */
  progress: { percent: number; lastReadAt: string } | null;
  ownedByMe: boolean;
  /** Only on its owner's personal shelf (LIB-36). */
  private: boolean;
  /** The shelves the book is on that the user is a member of. */
  shelves: { id: string; kind: "library" | "personal" | "shared"; name: string }[];
  /** What this user may do with the book, so clients never guess. */
  permissions: {
    edit: boolean;
    delete: boolean;
    downloadSource: boolean;
    moveToLibrary: boolean;
    makePrivate: boolean;
  };
}

export interface ListFilter {
  q?: string;
  visibility?: "library" | "private" | "shared";
  contributorId?: string;
  profile?: string;
  language?: string;
  tier?: "readable" | "searchable" | "full";
  /** The reader's own progress in the current pass (M08). */
  reading?: "not-started" | "reading" | "finished";
  sort: "title" | "author" | "series" | "added" | "read";
}

type SortKey = [string, string];

interface Principal {
  userId: string;
  role: Role;
}

export interface LibraryDeps {
  db: DatabaseSync;
  dataDir: string;
  clock: Clock;
  ids: Ids;
  log: Logger;
  backups: BackupService;
  settings: Settings;
  events: LibraryEvents;
  /**
   * The searchable tier (M10): a book's capability, and the embedding space whose vectors count as
   * searchable now. Left out, every book is `readable`.
   */
  search?: {
    capability(bookId: string): { tier: "readable" | "searchable" | "full"; facets: Record<string, string> };
    currentSpace(): string | null;
  };
}

/** About 12 megapixels: any real cover, decoded in well under a second. */
const COVER_UPLOAD_MAX_PIXELS = 12_000_000;

const notAllowed = (detail: string): ProblemError => new ProblemError(403, "book.not-allowed", "Not allowed", detail);

export class LibraryService {
  private readonly d: LibraryDeps;

  constructor(d: LibraryDeps) {
    this.d = d;
  }

  // ---- Views ----

  view(bookId: string, p: Principal): BookView {
    const { db } = this.d;
    const b = db.prepare(`SELECT * FROM books WHERE id = ?`).get(bookId) as Record<string, unknown> & {
      id: string;
      owner_user_id: string | null;
    };
    const { meta, provenance } = readMetadata(db, bookId);
    const contributors = db
      .prepare(
        `SELECT c.id, c.name, c.sort_name, bc.role FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id
         WHERE bc.book_id = ? ORDER BY bc.ordinal`,
      )
      .all(bookId) as { id: string; name: string; sort_name: string; role: string }[];
    const shelves = db
      .prepare(
        `SELECT s.id, s.kind, s.name, EXISTS (SELECT 1 FROM shelf_memberships m WHERE m.shelf_id = s.id AND m.user_id = ?) AS member
         FROM book_shelves bs JOIN shelves s ON s.id = bs.shelf_id WHERE bs.book_id = ? ORDER BY s.kind, s.id`,
      )
      .all(p.userId, bookId) as {
      id: string;
      kind: BookView["shelves"][number]["kind"];
      name: string;
      member: number;
    }[];
    const isPrivate = shelves.length > 0 && shelves.every((s) => s.kind === "personal");
    const prof = db.prepare(`SELECT * FROM book_profiles WHERE book_id = ?`).get(bookId) as
      | {
          profile_id: string | null;
          facets: string;
          policy: BoundaryPolicy;
          confidence: number;
          confirmed_by: string | null;
        }
      | undefined;
    const cv = b["current_content_version"] as string | null;
    const format = cv
      ? ((
          db.prepare(`SELECT source_format FROM content_versions WHERE book_id = ? AND id = ?`).get(bookId, cv) as
            { source_format: string } | undefined
        )?.source_format ?? null)
      : null;
    const owner = b.owner_user_id === p.userId;
    const admin = p.role === "admin";
    const rights: RightsChoice = { label: b["rights_label"] as RightsChoice["label"] };
    if (b["rights_source"]) rights.source = b["rights_source"] as string;
    if (b["rights_source_id"]) rights.sourceId = b["rights_source_id"] as string;
    if (b["rights_note"]) rights.note = b["rights_note"] as string;
    const src = db.prepare(`SELECT * FROM book_sources WHERE book_id = ?`).get(bookId) as
      Record<string, string> | undefined;
    const importedFrom: BookView["importedFrom"] = src
      ? {
          source: src["source"]!,
          sourceBookId: src["source_book_id"]!,
          sourceUrl: src["source_url"]!,
          edition: src["edition"]!,
          retrievedAt: src["retrieved_at"]!,
          treatment: src["treatment"] as "stripped" | "unchanged",
          removed: JSON.parse(src["removed"]!) as string[],
        }
      : null;
    const { contributors: _c, ...rest } = meta;
    void _c;
    return {
      id: bookId,
      ...rest,
      contributors: contributors.map((c) => ({ id: c.id, name: c.name, sortName: c.sort_name, role: c.role })),
      provenance,
      rights,
      wellKnown: b["well_known"] === 1,
      importedFrom,
      cover: {
        kind: b["cover_kind"] as BookView["cover"]["kind"],
        url: this.coverUrl(bookId),
        hasSourceCover:
          db.prepare(`SELECT 1 FROM book_covers WHERE book_id = ? AND kind = 'source' LIMIT 1`).get(bookId) !==
          undefined,
      },
      profile: {
        profileId: prof?.profile_id ?? null,
        label: prof?.profile_id ? (getProfile(prof.profile_id)?.label ?? prof.profile_id) : null,
        facets: prof ? (JSON.parse(prof.facets) as string[]) : ["prose"],
        policy: prof?.policy ?? "progressive",
        confidence: prof?.confidence ?? 0,
        confirmed: !!prof?.confirmed_by,
      },
      capability: this.d.search?.capability(bookId) ?? { tier: "readable", facets: {} },
      contentVersion: cv,
      sourceFormat: format,
      createdAt: b["created_at"] as string,
      updatedAt: (b["updated_at"] as string | null) ?? null,
      revision: b["revision"] as number,
      progress: this.progress(bookId, p.userId),
      ownedByMe: owner,
      private: isPrivate,
      shelves: shelves.filter((s) => s.member === 1).map(({ id, kind, name }) => ({ id, kind, name })),
      permissions: {
        edit: owner || admin,
        delete: admin || (owner && (isPrivate || this.othersWithData(bookId, b.owner_user_id) === 0)),
        downloadSource: (owner || admin) && cv !== null,
        moveToLibrary:
          owner && isPrivate && (admin || this.d.settings.get("library.membersMayAdd")) && p.role !== "supervised",
        makePrivate: admin && !isPrivate && b.owner_user_id !== null,
      },
    };
  }

  /** The cover URL changes whenever the cover would look different, so it can be cached forever. */
  private coverUrl(bookId: string): string {
    const { db } = this.d;
    const b = db.prepare(`SELECT cover_kind, cover_id, title FROM books WHERE id = ?`).get(bookId) as {
      cover_kind: string;
      cover_id: string | null;
      title: string | null;
    };
    const v =
      b.cover_kind === "generated"
        ? createHash("sha256")
            .update(JSON.stringify([b.title, this.authors(bookId)]))
            .digest("hex")
            .slice(0, 16)
        : b.cover_id!;
    return `/api/v1/books/${bookId}/cover?v=${v}`;
  }

  private authors(bookId: string): string[] {
    return (
      this.d.db
        .prepare(
          `SELECT c.name FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id
           WHERE bc.book_id = ? AND bc.role = 'author' ORDER BY bc.ordinal`,
        )
        .all(bookId) as { name: string }[]
    ).map((r) => r.name);
  }

  private othersWithData(bookId: string, ownerId: string | null): number {
    return [...bookUsersWithData(this.d.db, bookId)].filter((u) => u !== ownerId).length;
  }

  // ---- Browse and search (LIB-61, LIB-62) ----

  list(p: Principal, f: ListFilter, page: PageRequest<SortKey>): { items: BookView[]; nextCursor: string | null } {
    const { db } = this.d;
    const where: string[] = [`b.status = 'ready'`, accessibleBookSql("b")];
    const params: (string | number)[] = [p.userId, p.userId];
    if (f.q) {
      for (const term of fold(f.q).split(" ").filter(Boolean).slice(0, 10)) {
        where.push(`b.search_text LIKE ? ESCAPE '\\'`);
        params.push(`%${term.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
      }
    }
    if (f.visibility === "private") where.push(PRIVATE_SQL("b"));
    if (f.visibility === "library")
      where.push(
        `EXISTS (SELECT 1 FROM book_shelves x JOIN shelves s ON s.id = x.shelf_id WHERE x.book_id = b.id AND s.kind = 'library')`,
      );
    if (f.visibility === "shared")
      where.push(
        `EXISTS (SELECT 1 FROM book_shelves x JOIN shelves s ON s.id = x.shelf_id WHERE x.book_id = b.id AND s.kind = 'shared')`,
      );
    if (f.contributorId) {
      where.push(`EXISTS (SELECT 1 FROM book_contributors x WHERE x.book_id = b.id AND x.contributor_id = ?)`);
      params.push(f.contributorId);
    }
    if (f.profile === "none") where.push(`(bp.profile_id IS NULL)`);
    else if (f.profile) {
      where.push(`bp.profile_id = ?`);
      params.push(f.profile);
    }
    if (f.language) {
      where.push(`(lower(b.language) = ? OR lower(b.language) LIKE ? ESCAPE '\\')`);
      // LIKE wildcards in the filter are taken literally.
      params.push(f.language.toLowerCase(), `${f.language.toLowerCase().replace(/[\\%_]/g, "\\$&")}-%`);
    }
    // The tier filter matches the book's own tier, as the book view reports it: `searchable` while its
    // passages are ready for the current text in the current embedding space (M10), otherwise
    // `readable`. Nothing is `full` until the facets exist (M15).
    const space = this.d.search?.currentSpace() ?? null;
    const searchable = `EXISTS (SELECT 1 FROM facet_status fs WHERE fs.book_id = b.id AND fs.facet = 'passages'
      AND fs.state = 'ready' AND fs.active_version = b.current_content_version AND fs.active_space = ?)`;
    if (f.tier === "full") where.push(`0`);
    else if (f.tier && space === null) where.push(f.tier === "readable" ? `1` : `0`);
    else if (f.tier) {
      where.push(f.tier === "searchable" ? searchable : `NOT ${searchable}`);
      params.push(space!);
    }
    // Reading status from the reader's own reading state (M08): not started until the frontier moves;
    // finished from 99% of the counting text.
    const pct = `json_extract(rs.body, '$.frontierPercent')`;
    const started = `json_extract(rs.body, '$.frontier') IS NOT NULL`;
    if (f.reading === "not-started") where.push(`(rs.id IS NULL OR NOT (${started}))`);
    if (f.reading === "reading") where.push(`(rs.id IS NOT NULL AND ${started} AND ${pct} < 99)`);
    if (f.reading === "finished") where.push(`(rs.id IS NOT NULL AND ${started} AND ${pct} >= 99)`);
    const rows = db
      .prepare(
        `SELECT b.id, b.sort_title, b.title, b.series_name, b.series_index, b.created_at,
           (SELECT c.sort_name FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id
            WHERE bc.book_id = b.id AND bc.role = 'author' ORDER BY bc.ordinal LIMIT 1) AS author,
           rs.updated_at AS read_at
         FROM books b LEFT JOIN book_profiles bp ON bp.book_id = b.id
         LEFT JOIN sync_records rs ON rs.owner_id = ? AND rs.type = 'readingState' AND rs.book_id = b.id
           AND rs.deleted = 0
         WHERE ${where.join(" AND ")}`,
      )
      .all(p.userId, ...params) as {
      id: string;
      sort_title: string | null;
      title: string | null;
      series_name: string | null;
      series_index: number | null;
      created_at: string;
      author: string | null;
      read_at: string | null;
    }[];
    const t = (r: (typeof rows)[number]): string => fold(r.sort_title ?? r.title ?? "");
    const key = (r: (typeof rows)[number]): SortKey => {
      switch (f.sort) {
        case "title":
          return [t(r), r.id];
        case "author":
          return [`${fold(r.author ?? "￿")}\u0000${t(r)}`, r.id];
        case "series":
          // Books in a series first, by series then index; then the rest by title.
          return [
            r.series_name
              ? `0${fold(r.series_name)}\u0000${String(Math.round((r.series_index ?? 9999) * 1000)).padStart(10, "0")}`
              : `1${t(r)}`,
            r.id,
          ];
        case "added":
          // Newest first: invert the timestamp so the order stays ascending.
          return [invert(r.created_at), r.id];
        case "read":
          // Last read first, then books never opened, newest added first.
          return [r.read_at ? `0${invert(r.read_at)}` : `1${invert(r.created_at)}`, r.id];
      }
    };
    const keyed = rows.map((r) => ({ id: r.id, k: key(r) })).sort((a, b) => cmp(a.k, b.k));
    let start = 0;
    if (page.cursor) {
      start = keyed.findIndex((x) => cmp(x.k, page.cursor!) > 0);
      if (start === -1) start = keyed.length;
    }
    const slice = keyed.slice(start, start + page.limit);
    const more = start + page.limit < keyed.length;
    return {
      items: slice.map((x) => this.view(x.id, p)),
      nextCursor: more && slice.length ? encodeCursor(slice[slice.length - 1]!.k) : null,
    };
  }

  /** The reader's progress, by the same rule as the `reading` filter in `list`. */
  private progress(bookId: string, userId: string): BookView["progress"] {
    const rs = this.d.db
      .prepare(
        `SELECT json_extract(body, '$.frontierPercent') AS pct, json_extract(body, '$.frontier') IS NOT NULL AS started,
           updated_at FROM sync_records WHERE owner_id = ? AND type = 'readingState' AND book_id = ? AND deleted = 0`,
      )
      .get(userId, bookId) as { pct: number | null; started: number; updated_at: string } | undefined;
    return rs?.started ? { percent: rs.pct ?? 0, lastReadAt: rs.updated_at } : null;
  }

  // ---- Edits ----

  private book(bookId: string): { owner_user_id: string | null; revision: number; status: string } {
    return this.d.db.prepare(`SELECT owner_user_id, revision, status FROM books WHERE id = ?`).get(bookId) as {
      owner_user_id: string | null;
      revision: number;
      status: string;
    };
  }

  private checkEdit(bookId: string, p: Principal): void {
    const b = this.book(bookId);
    if (b.owner_user_id !== p.userId && p.role !== "admin")
      throw notAllowed("Only the book's owner or an admin can change it.");
  }

  /** updateMetadata: metadata fields, the rights label and the well-known mark, with compare-and-swap on the book's revision. */
  updateMetadata(bookId: string, p: Principal, body: unknown): BookView {
    this.checkEdit(bookId, p);
    const o = body as Record<string, unknown> | undefined;
    if (!o || typeof o !== "object") throw problems.validation([{ path: "", code: "invalid" }]);
    for (const k of Object.keys(o))
      if (!["revision", "metadata", "rights", "wellKnown"].includes(k))
        throw problems.validation([{ path: k, code: "unknown" }]);
    const revision = o["revision"];
    if (typeof revision !== "number" || !Number.isInteger(revision))
      throw problems.validation([{ path: "revision", code: "required" }]);
    const edit = o["metadata"] === undefined ? {} : parseMetadataEdit(o["metadata"]);
    const rights = o["rights"] === undefined ? undefined : parseRights(o["rights"], p.role, "rights");
    const wellKnown = o["wellKnown"];
    if (wellKnown !== undefined && typeof wellKnown !== "boolean")
      throw problems.validation([{ path: "wellKnown", code: "invalid" }]);
    const { db } = this.d;
    const now = this.d.clock.now().toISOString();
    transaction(db, () => {
      const changed = db
        .prepare(`UPDATE books SET revision = revision + 1 WHERE id = ? AND revision = ?`)
        .run(bookId, revision);
      if (changed.changes !== 1)
        throw new ProblemError(409, "book.stale-revision", "The book has changed", "Reload it and try again.");
      const next = applyEdit(readMetadata(db, bookId), edit, p.userId, now);
      writeMetadata(db, this.d, bookId, next.meta, next.provenance);
      if (rights) {
        db.prepare(
          `UPDATE books SET rights_label = ?, rights_source = ?, rights_source_id = ?, rights_note = ? WHERE id = ?`,
        ).run(rights.label, rights.source ?? null, rights.sourceId ?? null, rights.note ?? null, bookId);
      }
      if (wellKnown !== undefined)
        db.prepare(`UPDATE books SET well_known = ? WHERE id = ?`).run(wellKnown ? 1 : 0, bookId);
    });
    return this.view(bookId, p);
  }

  /** updateBookProfile (LIB §6.1). Structure facets are not changed here: that is a reconversion. */
  updateProfile(bookId: string, p: Principal, body: unknown): BookView {
    this.checkEdit(bookId, p);
    const choice = parseProfileChoice(body, "");
    if (choice.policy === "per-unit") {
      const units = this.d.db.prepare(`SELECT 1 FROM units WHERE book_id = ? LIMIT 1`).get(bookId);
      if (!units)
        throw problems.validation(
          [{ path: "policy", code: "invalid" }],
          "The per-unit policy needs essays, poems or entries detected as units.",
        );
    }
    const r = resolveProfile(choice.profileId, choice.policy);
    const before = this.d.db
      .prepare(`SELECT profile_id, confidence, signals FROM book_profiles WHERE book_id = ?`)
      .get(bookId) as { profile_id: string | null; confidence: number; signals: string } | undefined;
    writeProfile(this.d.db, bookId, {
      ...r,
      confidence: before?.confidence ?? 0,
      signals: before ? JSON.parse(before.signals) : [],
      confirmedBy: p.userId,
      at: this.d.clock.now().toISOString(),
    });
    if (before?.profile_id !== r.profileId)
      this.d.events.emit("book.profileChanged", { bookId, profileId: r.profileId });
    return this.view(bookId, p);
  }

  // ---- Covers (LIB-32) ----

  async uploadCover(bookId: string, p: Principal, bytes: Buffer, maxPixels: number): Promise<BookView> {
    this.checkEdit(bookId, p);
    let r: CoverResult;
    try {
      r = await makeCoverInWorker(bytes, Math.min(maxPixels, COVER_UPLOAD_MAX_PIXELS));
    } catch (e) {
      if (e instanceof CoverQueueFullError)
        throw problems.busy("Too many covers are being prepared at once. Try again in a moment.");
      throw e;
    }
    if (!r.ok) throw new ProblemError(422, "book.cover-invalid", "The image cannot be used as a cover", `${r.reason}.`);
    const { db } = this.d;
    const written: string[] = [];
    try {
      for (const img of r.images) {
        const rel = coverFile(bookId, r.id, img.size);
        const abs = path.join(this.d.dataDir, rel);
        if (existsSync(abs)) continue;
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs + ".partial", img.data);
        await rename(abs + ".partial", abs);
        written.push(abs);
      }
      transaction(db, () => {
        for (const img of r.images) {
          db.prepare(
            `INSERT OR IGNORE INTO book_covers (book_id, cover_id, kind, size, media_type, width, height, bytes, file)
             VALUES (?, ?, 'upload', ?, ?, ?, ?, ?, ?)`,
          ).run(
            bookId,
            r.id,
            img.size,
            img.mediaType,
            img.width,
            img.height,
            img.data.length,
            coverFile(bookId, r.id, img.size),
          );
        }
        db.prepare(`UPDATE books SET cover_kind = 'upload', cover_id = ?, updated_at = ? WHERE id = ?`).run(
          r.id,
          this.d.clock.now().toISOString(),
          bookId,
        );
      });
    } catch (e) {
      for (const f of written) await rm(f, { force: true });
      throw e;
    }
    this.pruneCovers(bookId);
    return this.view(bookId, p);
  }

  /** Go back to the source's cover, or to the generated one. */
  async chooseCover(bookId: string, p: Principal, use: unknown): Promise<BookView> {
    this.checkEdit(bookId, p);
    if (use !== "source" && use !== "generated") throw problems.validation([{ path: "use", code: "invalid" }]);
    const { db } = this.d;
    if (use === "source") {
      const src = db
        .prepare(`SELECT cover_id FROM book_covers WHERE book_id = ? AND kind = 'source' LIMIT 1`)
        .get(bookId) as { cover_id: string } | undefined;
      if (!src) throw problems.validation([{ path: "use", code: "invalid" }], "The book has no cover of its own.");
      db.prepare(`UPDATE books SET cover_kind = 'source', cover_id = ? WHERE id = ?`).run(src.cover_id, bookId);
    } else {
      db.prepare(`UPDATE books SET cover_kind = 'generated', cover_id = NULL WHERE id = ?`).run(bookId);
    }
    this.pruneCovers(bookId);
    return this.view(bookId, p);
  }

  /**
   * Forget uploaded covers that are no longer current; source covers stay so the reader can go back. The
   * files go with the garbage pass (gc.ts), once no retained backup names them.
   */
  private pruneCovers(bookId: string): void {
    const { db } = this.d;
    db.prepare(
      `DELETE FROM book_covers WHERE book_id = ? AND kind = 'upload' AND cover_id IS NOT (SELECT cover_id FROM books WHERE id = ?)`,
    ).run(bookId, bookId);
  }

  /** The cover to serve: a stored image file, or the generated SVG. */
  cover(bookId: string, size: CoverSize): { file: string; mediaType: string; bytes: number } | { svg: string } {
    const { db } = this.d;
    const b = db.prepare(`SELECT cover_kind, cover_id, title FROM books WHERE id = ?`).get(bookId) as {
      cover_kind: string;
      cover_id: string | null;
      title: string | null;
    };
    if (b.cover_kind !== "generated" && b.cover_id) {
      const c = db
        .prepare(`SELECT file, media_type, bytes FROM book_covers WHERE book_id = ? AND cover_id = ? AND size = ?`)
        .get(bookId, b.cover_id, size) as { file: string; media_type: string; bytes: number } | undefined;
      if (c) return { file: path.join(this.d.dataDir, c.file), mediaType: c.media_type, bytes: c.bytes };
    }
    return { svg: generatedCoverSvg(b.title ?? "", this.authors(bookId)) };
  }

  // ---- Delete (LIB-39, SRV-42) and source download (LIB-40) ----

  deletionPreview(bookId: string, p: Principal): { usersWithData: number; private: boolean; allowed: boolean } {
    const v = this.view(bookId, p);
    const { owner_user_id: owner } = this.d.db.prepare(`SELECT owner_user_id FROM books WHERE id = ?`).get(bookId) as {
      owner_user_id: string | null;
    };
    return { usersWithData: this.othersWithData(bookId, owner), private: v.private, allowed: v.permissions.delete };
  }

  /**
   * Delete a book: a backup first (RL6), then the book leaves every shelf and its text, asset and cover
   * rows go in the same transaction. The files wait for collectBookFiles, which removes them once no
   * retained backup names them. The book record stays as a tombstone so user data on it is kept as
   * `orphaned` with its quote selectors and stays in user export (P3, P4).
   */
  async deleteBook(bookId: string, p: Principal): Promise<{ usersWithData: number }> {
    const { db } = this.d;
    const check = (): BookView => {
      const v = this.view(bookId, p);
      if (!v.permissions.delete)
        throw notAllowed(
          v.ownedByMe
            ? "Other readers have reading state or notes on this book; ask an admin to delete it."
            : "Only the book's owner or an admin can delete it.",
        );
      return v;
    };
    check();
    let usersWithData = 0;
    await this.d.backups.backupNow("pre-destructive", `delete book ${bookId}`);
    const now = this.d.clock.now().toISOString();
    transaction(db, () => {
      // Checked again: the backup takes a while, and another reader may have started the book meanwhile.
      const v = check();
      const owner = this.book(bookId).owner_user_id;
      usersWithData = this.othersWithData(bookId, null);
      const changed = db
        .prepare(
          `UPDATE books SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ? AND status = 'ready'`,
        )
        .run(now, now, bookId);
      if (changed.changes !== 1) throw new ProblemError(404, "book.not-found", "Book not found");
      db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(bookId);
      // Open re-imports of the book end with it; their staged files go with import expiry.
      db.prepare(
        `UPDATE imports SET status = 'cancelled', updated_at = ?
         WHERE target_book_id = ? AND status IN ('received', 'converting', 'awaiting-confirmation')`,
      ).run(now, bookId);
      for (const t of ["blocks", "sections", "units", "assets", "book_covers"]) {
        db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
      }
      // The content version records stay (user data names them), marked pruned: their text is gone.
      db.prepare(`UPDATE content_versions SET status = 'pruned' WHERE book_id = ?`).run(bookId);
      db.prepare(`UPDATE books SET cover_kind = 'generated', cover_id = NULL WHERE id = ?`).run(bookId);
      // SRV-42: an admin deleting someone's private book tells them.
      if (v.private && owner && owner !== p.userId) {
        db.prepare(`INSERT INTO user_notices (id, user_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)`).run(
          uuid7(this.d.ids, this.d.clock.now()),
          owner,
          "book.deleted-by-admin",
          `An admin removed your private book "${v.title}" to free storage. Your notes on it are kept.`,
          now,
        );
      }
    });
    // Files are removed later by the garbage pass (gc.ts), once no retained backup names them.
    this.d.events.emit("book.deleted", { bookId });
    this.d.log.info("book deleted", { bookId, usersWithData, byAdmin: p.role === "admin" });
    return { usersWithData };
  }

  source(bookId: string, p: Principal): { file: string; fileName: string; mediaType: string } {
    const v = this.view(bookId, p);
    if (!v.permissions.downloadSource)
      throw notAllowed("Only the book's owner or an admin can download its source file.");
    const cv = this.d.db
      .prepare(`SELECT source_file, source_format FROM content_versions WHERE book_id = ? AND id = ?`)
      .get(bookId, v.contentVersion) as { source_file: string; source_format: string };
    const safe =
      v.title
        .replace(/[^\p{L}\p{N} ._-]/gu, "")
        .trim()
        .slice(0, 80) || "book";
    return {
      file: path.join(this.d.dataDir, cv.source_file),
      fileName: `${safe}.${cv.source_format}`,
      // The original bytes, in whatever encoding the file had: no charset is claimed.
      mediaType: cv.source_format === "epub" ? "application/epub+zip" : "text/plain",
    };
  }

  // ---- Contributors (LIB-30) ----

  /** Contributors on books the user can access, with how many such books. */
  contributors(p: Principal): { id: string; name: string; sortName: string; books: number }[] {
    return (
      this.d.db
        .prepare(
          `SELECT c.id, c.name, c.sort_name, COUNT(DISTINCT b.id) AS books
           FROM contributors c JOIN book_contributors bc ON bc.contributor_id = c.id JOIN books b ON b.id = bc.book_id
           WHERE b.status = 'ready' AND ${accessibleBookSql("b")}
           GROUP BY c.id ORDER BY c.sort_name COLLATE NOCASE, c.id`,
        )
        .all(p.userId, p.userId) as { id: string; name: string; sort_name: string; books: number }[]
    ).map((c) => ({ id: c.id, name: c.name, sortName: c.sort_name, books: c.books }));
  }

  private contributorRow(id: string): {
    id: string;
    name: string;
    sort_name: string;
    name_key: string;
    alt_names: string;
  } {
    const c = this.d.db.prepare(`SELECT * FROM contributors WHERE id = ?`).get(id) as
      { id: string; name: string; sort_name: string; name_key: string; alt_names: string } | undefined;
    if (!c) throw new ProblemError(404, "contributor.not-found", "Contributor not found");
    return c;
  }

  private affectedBooks(contributorId: string): string[] {
    return (
      this.d.db
        .prepare(`SELECT DISTINCT book_id FROM book_contributors WHERE contributor_id = ?`)
        .all(contributorId) as {
        book_id: string;
      }[]
    ).map((r) => r.book_id);
  }

  /** Rename an admin's way: the old spelling stays as an alternate name, so future imports still match. */
  updateContributor(
    id: string,
    body: unknown,
  ): { before: unknown; after: { id: string; name: string; sortName: string } } {
    const c = this.contributorRow(id);
    const o = body as Record<string, unknown> | undefined;
    if (!o || typeof o !== "object") throw problems.validation([{ path: "", code: "invalid" }]);
    for (const k of Object.keys(o))
      if (!["name", "sortName"].includes(k)) throw problems.validation([{ path: k, code: "unknown" }]);
    const name = o["name"] === undefined ? c.name : o["name"];
    const sortName = o["sortName"] === undefined ? c.sort_name : o["sortName"];
    if (typeof name !== "string" || !name.trim() || name.length > 500)
      throw problems.validation([{ path: "name", code: "invalid" }]);
    if (typeof sortName !== "string" || !sortName.trim() || sortName.length > 500)
      throw problems.validation([{ path: "sortName", code: "invalid" }]);
    const key = nameKey(name);
    const { db } = this.d;
    transaction(db, () => {
      if (key !== c.name_key) {
        const other = db.prepare(`SELECT id FROM contributors WHERE name_key = ? AND id <> ?`).get(key, id);
        if (other)
          throw new ProblemError(
            409,
            "contributor.name-taken",
            "Another contributor has this name",
            "Merge them instead.",
          );
        const alts = new Set(JSON.parse(c.alt_names) as string[]);
        alts.add(c.name_key);
        alts.delete(key);
        db.prepare(`UPDATE contributors SET alt_names = ? WHERE id = ?`).run(JSON.stringify([...alts]), id);
      }
      db.prepare(`UPDATE contributors SET name = ?, sort_name = ?, name_key = ? WHERE id = ?`).run(
        name.trim(),
        sortName.trim(),
        key,
        id,
      );
      for (const b of this.affectedBooks(id)) refreshSearchText(db, b);
    });
    return {
      before: { name: c.name, sortName: c.sort_name },
      after: { id, name: name.trim(), sortName: sortName.trim() },
    };
  }

  /** Merge one contributor into another: its books move over and its names become alternate names. */
  mergeContributor(id: string, intoId: unknown): { id: string; name: string; sortName: string } {
    if (typeof intoId !== "string" || intoId === id) throw problems.validation([{ path: "intoId", code: "invalid" }]);
    const from = this.contributorRow(id);
    const into = this.contributorRow(intoId);
    const { db } = this.d;
    transaction(db, () => {
      const books = this.affectedBooks(id);
      db.prepare(
        `INSERT OR IGNORE INTO book_contributors (book_id, contributor_id, role, ordinal)
         SELECT book_id, ?, role, ordinal FROM book_contributors WHERE contributor_id = ?`,
      ).run(intoId, id);
      db.prepare(`DELETE FROM book_contributors WHERE contributor_id = ?`).run(id);
      const alts = new Set([
        ...(JSON.parse(into.alt_names) as string[]),
        ...(JSON.parse(from.alt_names) as string[]),
        from.name_key,
      ]);
      alts.delete(into.name_key);
      db.prepare(`UPDATE contributors SET alt_names = ? WHERE id = ?`).run(JSON.stringify([...alts]), intoId);
      // The kept record carries every restriction of both (S2), until an admin decides about it again.
      const theirs = storedClassification(db, id);
      const own = storedClassification(db, intoId);
      if (theirs && !own)
        db.prepare(`UPDATE contributor_classifications SET contributor_id = ? WHERE contributor_id = ?`).run(
          intoId,
          id,
        );
      else if (theirs && own) {
        const c = combine(own, theirs);
        db.prepare(
          `UPDATE contributor_classifications SET real_person = ?, policy_role = ?, also = ? WHERE contributor_id = ?`,
        ).run(c.realPerson, c.policyRole, JSON.stringify(c.also ?? []), intoId);
      }
      db.prepare(`DELETE FROM contributors WHERE id = ?`).run(id);
      for (const b of books) refreshSearchText(db, b);
    });
    return { id: into.id, name: into.name, sortName: into.sort_name };
  }

  // ---- Storage (SRV-40) ----

  async storage(): Promise<{
    totalBytes: number;
    databaseBytes: number;
    freeBytes: number;
    diskBytes: number;
    warningBelowBytes: number;
    lowSpace: boolean;
    books: (Omit<import("./storage.ts").BookStorage, "ownerUserId"> & {
      title: string | null;
      owner: { id: string; displayName: string } | null;
    })[];
    users: { id: string; displayName: string; privateBooks: number; privateBytes: number }[];
  }> {
    const { db, dataDir } = this.d;
    const all = bookStorage(db, dataDir);
    const users = new Map(
      (db.prepare(`SELECT id, display_name FROM users`).all() as { id: string; display_name: string }[]).map((u) => [
        u.id,
        u.display_name,
      ]),
    );
    const titles = new Map(
      (db.prepare(`SELECT id, title FROM books`).all() as { id: string; title: string | null }[]).map((b) => [
        b.id,
        b.title,
      ]),
    );
    const books = all
      .map(({ ownerUserId, ...b }) => ({
        ...b,
        // A private book shows only its size and owner (LIB-36, P2).
        title: b.private ? null : (titles.get(b.bookId) ?? null),
        owner: ownerUserId ? { id: ownerUserId, displayName: users.get(ownerUserId) ?? "" } : null,
      }))
      .sort((a, b) => b.totalBytes - a.totalBytes || a.bookId.localeCompare(b.bookId));
    const perUser = new Map<string, { privateBooks: number; privateBytes: number }>();
    for (const b of all) {
      if (!b.private || !b.ownerUserId) continue;
      const u = perUser.get(b.ownerUserId) ?? { privateBooks: 0, privateBytes: 0 };
      u.privateBooks++;
      u.privateBytes += b.totalBytes;
      perUser.set(b.ownerUserId, u);
    }
    const dbFile = (
      db.prepare(`SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()`).get() as {
        n: number;
      }
    ).n;
    const { freeBytes, diskBytes } = await diskSpace(dataDir);
    const warn = this.d.settings.get("storage.freeSpaceWarningBytes");
    return {
      totalBytes: all.reduce((n, b) => n + b.totalBytes, 0) + dbFile,
      databaseBytes: dbFile,
      freeBytes,
      diskBytes,
      warningBelowBytes: warn,
      lowSpace: freeBytes < warn,
      books,
      users: [...perUser.entries()]
        .map(([id, u]) => ({ id, displayName: users.get(id) ?? "", ...u }))
        .sort((a, b) => b.privateBytes - a.privateBytes),
    };
  }

  // ---- Notices (SRV-42) ----

  notices(userId: string): { id: string; kind: string; message: string; createdAt: string }[] {
    return (
      this.d.db
        .prepare(
          `SELECT id, kind, message, created_at FROM user_notices WHERE user_id = ? AND dismissed_at IS NULL ORDER BY id DESC LIMIT 50`,
        )
        .all(userId) as { id: string; kind: string; message: string; created_at: string }[]
    ).map((n) => ({ id: n.id, kind: n.kind, message: n.message, createdAt: n.created_at }));
  }

  dismissNotice(userId: string, id: string): void {
    const r = this.d.db
      .prepare(`UPDATE user_notices SET dismissed_at = ? WHERE id = ? AND user_id = ? AND dismissed_at IS NULL`)
      .run(this.d.clock.now().toISOString(), id, userId);
    if (r.changes !== 1) throw new ProblemError(404, "notice.not-found", "Notice not found");
  }
}

function cmp(a: SortKey, b: SortKey): number {
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
}

/** Reverse the order of an ISO timestamp by complementing its digits. */
function invert(iso: string): string {
  return iso.replace(/\d/g, (d) => String(9 - Number(d)));
}

export function isSortKey(v: unknown): v is SortKey {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string";
}

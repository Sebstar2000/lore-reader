// SPDX-License-Identifier: AGPL-3.0-only
// The admin activity log (SRV-39a): metadata only. Books added (by whom, when, which shelf) and reading
// sessions (who, which book, when, how long, how far). Never book text, annotation or note text, or
// conversation text; a private book shows only that it is private, its owner and its size (P1, P2,
// SRV-I9). Conversations join at M14. An instance setting switches the log off; sessions read while it is
// off never appear in it.
import type { DatabaseSync } from "node:sqlite";
import { PRIVATE_SQL, bookStorage } from "../library/storage.ts";
import type { Clock } from "../determinism.ts";
import type { Settings } from "../settings.ts";

export type ActivityBook = { id: string; title: string | null; private: false } | { private: true; sizeBytes: number };

export type ActivityEntry =
  | {
      kind: "book-added";
      at: string;
      userId: string | null;
      userName: string | null;
      book: ActivityBook;
      shelf: "library" | "personal" | "shared";
    }
  | {
      kind: "reading-session";
      at: string;
      userId: string;
      userName: string | null;
      book: ActivityBook;
      startedAt: string;
      endedAt: string;
      durationSeconds: number;
      medium: "reading" | "listening";
      /** Percent of the book's counting text; absent for private books. */
      range?: { fromPercent: number; toPercent: number };
    };

export class ActivityLog {
  private readonly db: DatabaseSync;
  private readonly dataDir: string;
  private readonly clock: Clock;
  private readonly settings: Settings;
  readonly retentionDays: number;

  constructor(d: { db: DatabaseSync; dataDir: string; clock: Clock; settings: Settings; retentionDays: number }) {
    this.db = d.db;
    this.dataDir = d.dataDir;
    this.clock = d.clock;
    this.settings = d.settings;
    this.retentionDays = d.retentionDays;
  }

  enabled(): boolean {
    return this.settings.get("activity.logEnabled");
  }

  /** Newest first, entries strictly before `before` (an ISO time), at most `limit`. */
  list(opts: { limit: number; before?: string }): { entries: ActivityEntry[]; nextBefore: string | null } {
    if (!this.enabled()) return { entries: [], nextBefore: null };
    const since = new Date(this.clock.now().getTime() - this.retentionDays * 86_400_000).toISOString();
    const before = opts.before ?? "9999";
    const limit = opts.limit;
    const sizes = new Map<string, number>();
    const bookView = (id: string, title: string | null, isPrivate: number): ActivityBook => {
      if (!isPrivate) return { id, title, private: false };
      if (!sizes.has(id)) sizes.set(id, bookStorage(this.db, this.dataDir, "b.id = ?", id)[0]?.totalBytes ?? 0);
      return { private: true, sizeBytes: sizes.get(id)! };
    };
    const added = this.db
      .prepare(
        `SELECT bs.added_at AS at, bs.added_by AS user_id, u.display_name AS user_name, b.id, b.title, s.kind AS shelf,
           ${PRIVATE_SQL("b")} AS private
         FROM book_shelves bs JOIN books b ON b.id = bs.book_id JOIN shelves s ON s.id = bs.shelf_id
         LEFT JOIN users u ON u.id = bs.added_by
         WHERE b.status = 'ready' AND bs.added_at >= ? AND bs.added_at < ?
         ORDER BY bs.added_at DESC LIMIT ?`,
      )
      .all(since, before, limit) as {
      at: string;
      user_id: string | null;
      user_name: string | null;
      id: string;
      title: string | null;
      shelf: "library" | "personal" | "shared";
      private: number;
    }[];
    const sessions = this.db
      .prepare(
        `SELECT rs.*, u.display_name AS user_name, b.title, ${PRIVATE_SQL("b")} AS private
         FROM reading_sessions rs JOIN books b ON b.id = rs.book_id LEFT JOIN users u ON u.id = rs.user_id
         WHERE rs.logged = 1 AND rs.ended_at >= ? AND rs.ended_at < ?
         ORDER BY rs.ended_at DESC LIMIT ?`,
      )
      .all(since, before, limit) as {
      user_id: string;
      user_name: string | null;
      book_id: string;
      title: string | null;
      private: number;
      started_at: string;
      ended_at: string;
      medium: "reading" | "listening";
      from_percent: number;
      to_percent: number;
    }[];
    const entries: ActivityEntry[] = [
      ...added.map((a): ActivityEntry => ({
        kind: "book-added",
        at: a.at,
        userId: a.user_id,
        userName: a.user_name,
        book: bookView(a.id, a.title, a.private),
        shelf: a.shelf,
      })),
      ...sessions.map((s): ActivityEntry => {
        const book = bookView(s.book_id, s.title, s.private);
        return {
          kind: "reading-session",
          at: s.ended_at,
          userId: s.user_id,
          userName: s.user_name,
          book,
          startedAt: s.started_at,
          endedAt: s.ended_at,
          durationSeconds: Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000),
          medium: s.medium,
          ...(book.private ? {} : { range: { fromPercent: s.from_percent, toPercent: s.to_percent } }),
        };
      }),
    ]
      .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
      .slice(0, limit);
    const full = added.length === limit || sessions.length === limit;
    return { entries, nextBefore: full && entries.length ? entries.at(-1)!.at : null };
  }
}

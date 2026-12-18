// SPDX-License-Identifier: AGPL-3.0-only
// The admin activity log (SRV-39a): metadata only. Books added (by whom, when, which shelf) and reading
// sessions (who, which book, when, how long, how far). Never book text, annotation or note text, or
// conversation text. A private book shows only that it is private, its owner and its size (P1, P2,
// SRV-I9): its added entry has no title or id, and reading sessions in it are left out of the log, since
// their times, duration and medium are more than owner and size. Conversations (who, which book and voice, when, how many turns, what they cost) are read from the conversation tables, never their text. An instance setting switches the log off; sessions read while it is
// off never appear in it.
import type { DatabaseSync } from "node:sqlite";
import { PRIVATE_SQL, bookStorage } from "../library/storage.ts";
import type { Clock } from "../determinism.ts";
import type { Settings } from "../settings.ts";

export type ActivityBook = { id: string; title: string | null; private: false } | { private: true; sizeBytes: number };

/** Where a page of the log ends: entries sort newest first by (at, kind, id). */
type Key = [at: string, kind: string, id: string];

const encodeCursor = (k: Key): string => Buffer.from(JSON.stringify(k)).toString("base64url");

/** The key a cursor names, or null if it is not one this log made. */
export function decodeActivityCursor(c: string): Key | null {
  try {
    const k = JSON.parse(Buffer.from(c, "base64url").toString()) as unknown;
    return Array.isArray(k) && k.length === 3 && k.every((x) => typeof x === "string") ? (k as Key) : null;
  } catch {
    return null;
  }
}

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
      /** Percent of the book's counting text. */
      range: { fromPercent: number; toPercent: number };
    }
  | {
      kind: "conversation";
      at: string;
      userId: string;
      userName: string | null;
      book: ActivityBook;
      voiceId: string;
      startedAt: string;
      turns: number;
      /** In the instance currency; null when a price was unknown. */
      cost: number | null;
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

  /** Newest first, at most `limit` entries after the cursor. */
  list(opts: { limit: number; cursor?: Key }): { entries: ActivityEntry[]; nextCursor: string | null } {
    if (!this.enabled()) return { entries: [], nextCursor: null };
    const since = new Date(this.clock.now().getTime() - this.retentionDays * 86_400_000).toISOString();
    const after = opts.cursor ?? ["9999", "", ""];
    const limit = opts.limit;
    const sizes = new Map<string, number>();
    const bookView = (id: string, title: string | null, isPrivate: number): ActivityBook => {
      if (!isPrivate) return { id, title, private: false };
      if (!sizes.has(id)) sizes.set(id, bookStorage(this.db, this.dataDir, "b.id = ?", id)[0]?.totalBytes ?? 0);
      return { private: true, sizeBytes: sizes.get(id)! };
    };
    // Each kind is read in (at, kind, id) order from the cursor, so equal times never fall between pages.
    const added = this.db
      .prepare(
        `SELECT bs.added_at AS at, bs.book_id || ':' || bs.shelf_id AS key, bs.added_by AS user_id,
           u.display_name AS user_name, b.id, b.title, s.kind AS shelf, ${PRIVATE_SQL("b")} AS private
         FROM book_shelves bs JOIN books b ON b.id = bs.book_id JOIN shelves s ON s.id = bs.shelf_id
         LEFT JOIN users u ON u.id = bs.added_by
         WHERE b.status = 'ready' AND bs.added_at >= ?
           AND (bs.added_at, 'book-added', bs.book_id || ':' || bs.shelf_id) < (?, ?, ?)
         ORDER BY bs.added_at DESC, key DESC LIMIT ?`,
      )
      .all(since, ...after, limit) as {
      at: string;
      key: string;
      user_id: string | null;
      user_name: string | null;
      id: string;
      title: string | null;
      shelf: "library" | "personal" | "shared";
      private: number;
    }[];
    const sessions = this.db
      .prepare(
        `SELECT rs.*, u.display_name AS user_name, b.title
         FROM reading_sessions rs JOIN books b ON b.id = rs.book_id LEFT JOIN users u ON u.id = rs.user_id
         WHERE rs.logged = 1 AND NOT ${PRIVATE_SQL("b")} AND rs.ended_at >= ?
           AND (rs.ended_at, 'reading-session', rs.id) < (?, ?, ?)
         ORDER BY rs.ended_at DESC, rs.id DESC LIMIT ?`,
      )
      .all(since, ...after, limit) as {
      id: string;
      user_id: string;
      user_name: string | null;
      book_id: string;
      title: string | null;
      started_at: string;
      ended_at: string;
      medium: "reading" | "listening";
      from_percent: number;
      to_percent: number;
    }[];
    const conversations = this.db
      .prepare(
        `SELECT c.id, c.owner_user_id AS user_id, u.display_name AS user_name, c.participants, c.created_at,
           c.last_activity_at AS at, b.id AS book_id, b.title,
           (SELECT COUNT(*) FROM turns t WHERE t.conversation_id = c.id AND t.author = 'reader') AS turns,
           (SELECT SUM(json_extract(t.usage, '$.cost')) FROM turns t WHERE t.conversation_id = c.id) AS cost,
           (SELECT COUNT(*) FROM turns t WHERE t.conversation_id = c.id AND t.usage IS NOT NULL
              AND json_extract(t.usage, '$.cost') IS NULL) AS unknown
         FROM conversations c JOIN users u ON u.id = c.owner_user_id
         JOIN books b ON b.id = (SELECT MIN(cb.book_id) FROM conversation_books cb WHERE cb.conversation_id = c.id)
         WHERE c.deleted_at IS NULL AND NOT ${PRIVATE_SQL("b")} AND c.last_activity_at >= ?
           AND (c.last_activity_at, 'conversation', c.id) < (?, ?, ?)
         ORDER BY c.last_activity_at DESC, c.id DESC LIMIT ?`,
      )
      .all(since, ...after, limit) as {
      id: string;
      user_id: string;
      user_name: string | null;
      participants: string;
      created_at: string;
      at: string;
      book_id: string;
      title: string | null;
      turns: number;
      cost: number | null;
      unknown: number;
    }[];
    const keyed: [Key, ActivityEntry][] = [
      ...added.map((a): [Key, ActivityEntry] => [
        [a.at, "book-added", a.key],
        {
          kind: "book-added",
          at: a.at,
          userId: a.user_id,
          userName: a.user_name,
          book: bookView(a.id, a.title, a.private),
          shelf: a.shelf,
        },
      ]),
      ...sessions.map((s): [Key, ActivityEntry] => [
        [s.ended_at, "reading-session", s.id],
        {
          kind: "reading-session",
          at: s.ended_at,
          userId: s.user_id,
          userName: s.user_name,
          book: { id: s.book_id, title: s.title, private: false },
          startedAt: s.started_at,
          endedAt: s.ended_at,
          durationSeconds: Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000),
          medium: s.medium,
          range: { fromPercent: s.from_percent, toPercent: s.to_percent },
        },
      ]),
      ...conversations.map((c): [Key, ActivityEntry] => [
        [c.at, "conversation", c.id],
        {
          kind: "conversation",
          at: c.at,
          userId: c.user_id,
          userName: c.user_name,
          book: { id: c.book_id, title: c.title, private: false },
          voiceId: (JSON.parse(c.participants) as { voiceId: string }[])[0]?.voiceId ?? "",
          startedAt: c.created_at,
          turns: c.turns,
          cost: c.unknown > 0 ? null : Math.round((c.cost ?? 0) * 1e6) / 1e6,
        },
      ]),
    ];
    const cmp = (x: Key, y: Key): number => {
      for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? 1 : -1;
      return 0;
    };
    const page = keyed.sort((x, y) => cmp(x[0], y[0])).slice(0, limit);
    const full = added.length === limit || sessions.length === limit || conversations.length === limit;
    return {
      entries: page.map((x) => x[1]),
      nextCursor: full && page.length ? encodeCursor(page.at(-1)![0]) : null,
    };
  }
}

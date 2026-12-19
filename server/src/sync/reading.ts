// SPDX-License-Identifier: AGPL-3.0-only
// Reading state on the server (sync-and-offline §4.3, data model §6): reading reports, the frontier rules,
// mark as read, "Move my progress back to here", "Start again" with reading passes, and reading sessions.
//
// The frontier is computed here from reported movement, never written by a client (B1, SD4). It moves only
// through reading spans that start at or before it (plus the tolerance), mark-as-read, or a confirmed move
// back; opening, restoring, jumps and seeks never move it, and points in apparatus round down (B6,
// SYNC-I6). Reports on an older content version are remapped first; if that fails nothing moves (SYNC-26).
import type { DatabaseSync } from "node:sqlite";
import {
  type Body,
  comparePoints,
  type Envelope,
  type Locator,
  type Point,
  type ReadingBasis,
  type ReadingStateBody,
  type TextRange,
} from "@lore/api";
import { transaction } from "../db/database.ts";
import type { Clock, Ids } from "../determinism.ts";
import { ProblemError, problems, type FieldError } from "../http/problem.ts";
import type { CanonicalText } from "../library/text.ts";
import { TextError } from "../library/text.ts";
import type { Logger } from "../log/logger.ts";
import type { Settings } from "../settings.ts";
import { type SyncService, type Writer } from "./service.ts";

/** A reading session closes after this pause; the next span starts a new one (SYNC-25b). */
export const sessionGapMs = 30 * 60 * 1000;
const reportIdPattern = /^[A-Za-z0-9_-]{8,64}$/;
const maxReports = 200;

export interface ReadingWriter extends Writer {
  /** The sign-in session, so sessions on two devices stay apart. */
  sessionRef: string | null;
}

export interface ReportResult {
  reportId: string;
  status: "applied" | "duplicate" | "rejected";
  /** A span that moved the frontier. */
  advanced?: boolean;
  reason?: string;
}

export const readingProblems = {
  conflict: (record: Envelope) => {
    const e = new ProblemError(
      409,
      "reading.conflict",
      "Reading state changed",
      "The reading state changed on another device. Nothing was applied; the current state is attached.",
    );
    e.extensions = { record };
    return e;
  },
  confirmationRequired: () =>
    new ProblemError(400, "reading.confirmation-required", "Confirmation required", "Send confirmed: true."),
  notBehind: () =>
    new ProblemError(
      400,
      "reading.not-behind",
      "Not behind your progress",
      'The point is past your progress; use "Mark as read up to here" instead.',
    ),
  unknownContentVersion: () =>
    new ProblemError(
      404,
      "reading.unknown-content-version",
      "Unknown content version",
      "The server no longer has this content version. Reopen the book.",
    ),
  invalidLocator: () => new ProblemError(400, "reading.invalid-locator", "Invalid locator"),
  staleBasis: (record: Envelope) => {
    const e = new ProblemError(
      409,
      "reading.stale-basis",
      "Reading restarted or moved back",
      "This was captured before the reader started again or moved their progress back. Nothing was applied; the current state is attached.",
    );
    e.extensions = { record };
    return e;
  },
  remapFailed: () =>
    new ProblemError(
      409,
      "reading.remap-failed",
      "Position could not be carried forward",
      "The book's text changed and this point could not be carried to the current version. Nothing moved.",
    ),
};

function isLocator(v: unknown): v is Locator {
  const l = v as Locator | null;
  return (
    !!l &&
    typeof l === "object" &&
    typeof l.blockId === "string" &&
    l.blockId.length > 0 &&
    l.blockId.length <= 128 &&
    Number.isInteger(l.offset) &&
    l.offset >= 0
  );
}

function isRange(v: unknown): v is TextRange {
  const r = v as TextRange | null;
  return !!r && typeof r === "object" && isLocator(r.start) && isLocator(r.end);
}

function basisFrom(v: unknown): ReadingBasis {
  const b = v as ReadingBasis | null;
  const fields: FieldError[] = [];
  if (!b || typeof b !== "object") fields.push({ path: "basis", code: "required" });
  else {
    if (b.passId !== null && (typeof b.passId !== "string" || !b.passId))
      fields.push({ path: "basis.passId", code: "invalid" });
    if (!Number.isInteger(b.generation) || b.generation < 0) fields.push({ path: "basis.generation", code: "invalid" });
  }
  if (fields.length) throw problems.validation(fields);
  return { passId: b!.passId, generation: b!.generation };
}

const emptyState = (bookId: string): ReadingStateBody => ({
  bookId,
  passId: null,
  generation: 0,
  contentVersion: null,
  position: null,
  visibleRange: null,
  frontier: null,
  reachedUnits: [],
  frontierPercent: 0,
});

export class ReadingService {
  private readonly db: DatabaseSync;
  private readonly sync: SyncService;
  private readonly text: CanonicalText;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly log: Logger;
  private readonly settings: Settings;
  /** About one screen of text, in counting characters (SO2). */
  readonly toleranceChars: number;

  constructor(d: {
    db: DatabaseSync;
    sync: SyncService;
    text: CanonicalText;
    clock: Clock;
    ids: Ids;
    log: Logger;
    settings: Settings;
    toleranceChars: number;
  }) {
    this.db = d.db;
    this.sync = d.sync;
    this.text = d.text;
    this.clock = d.clock;
    this.ids = d.ids;
    this.log = d.log;
    this.settings = d.settings;
    this.toleranceChars = d.toleranceChars;
  }

  /**
   * The reader's state for a book, carried to the current content version. A book never read has a
   * defined "not started" state with revision 0 (B12).
   */
  state(w: Writer, bookId: string): Envelope {
    const out = transaction(this.db, () => this.current(w, bookId));
    if (out.changed) this.sync.notify(w.userId);
    return out.env;
  }

  /** The stored state, remapped to the current version when the book's text changed (SYNC-26). */
  private current(w: Writer, bookId: string): { env: Envelope; body: ReadingStateBody; changed: boolean } {
    const env = this.sync.byScope(w.userId, "readingState", bookId);
    if (!env) {
      const body = emptyState(bookId);
      return {
        env: {
          type: "readingState",
          id: `none-${bookId}`.slice(0, 64),
          ownerId: w.userId,
          revision: 0,
          deleted: false,
          updatedAt: this.clock.now().toISOString(),
          body: body as unknown as Body,
        },
        body,
        changed: false,
      };
    }
    const body = env.body as unknown as ReadingStateBody;
    const cur = this.text.currentVersion(bookId);
    if (!body.contentVersion || body.contentVersion === cur) return { env, body, changed: false };
    const from = body.contentVersion;
    try {
      const frontierPoint = body.frontier ? this.text.toPoint(bookId, body.frontier, from) : null;
      const remapped = frontierPoint ? this.text.remapPoint(bookId, from, cur, frontierPoint, "down") : null;
      const position = body.position ? this.text.remapLocator(bookId, from, cur, body.position, "down") : null;
      if (frontierPoint && !remapped) throw new Error("frontier did not resolve");
      // A position that does not carry over is not replaced by none: the whole state waits (B12).
      if (body.position && !position) throw new Error("position did not resolve");
      const reachedUnits = this.remapReach(bookId, from, cur, body.reachedUnits);
      const next: ReadingStateBody = {
        ...body,
        contentVersion: cur,
        position: position ?? null,
        visibleRange: null,
        frontier: remapped ? this.text.locatorOf(bookId, remapped, cur) : null,
        reachedUnits,
        frontierPercent: remapped ? this.text.percentAt(bookId, remapped, cur) : 0,
      };
      const updated = this.sync.serverUpdate(w, "readingState", env.id, env.revision, next as unknown as Body);
      return { env: updated, body: next, changed: true };
    } catch (e) {
      // B12: the state stays on its old version; the boundary layer refuses rather than guess (SYNC-26).
      this.log.warn("reading state could not be carried to the current content version", {
        code: "reading.remap-failed",
        bookId,
        from,
        to: cur,
        error: (e as Error).message,
      });
      return { env, body, changed: false };
    }
  }

  /** The current pass's state, created at the first reading with its pass (SYNC-25a). */
  private ensure(w: Writer, bookId: string): { env: Envelope; body: ReadingStateBody } {
    const cur = this.current(w, bookId);
    if (cur.env.revision > 0) return cur;
    const passId = this.newId();
    this.sync.serverCreate(w, {
      type: "readingPass",
      id: passId,
      bookId,
      body: {
        bookId,
        startedAt: this.clock.now().toISOString(),
        endedAt: null,
        label: null,
        frontier: null,
        position: null,
        contentVersion: null,
      },
    });
    const body: ReadingStateBody = { ...emptyState(bookId), passId, contentVersion: this.text.currentVersion(bookId) };
    const env = this.sync.serverCreate(w, {
      type: "readingState",
      id: this.newId(),
      bookId,
      scope: bookId,
      body: body as unknown as Body,
    });
    return { env, body };
  }

  private newId(): string {
    return this.ids.hex(16);
  }

  /**
   * Reach carried to a new version from evidence (BND-3, SYNC-28): a unit there is reached when every one
   * of its blocks lay in a unit reached in the old version. A split of a reached unit stays reached; a merge
   * with an unreached one does not, so a revision never grants text the reader had not reached.
   */
  private remapReach(bookId: string, from: string, cur: string, reached: readonly string[]): string[] {
    const old = this.units(bookId, from).filter((u) => reached.includes(u.id));
    if (!old.length) return [];
    const fromView = this.text.view(bookId, from);
    const read = new Set<string>();
    for (const u of old) for (let s = u.startSeq; s <= u.endSeq; s++) read.add(fromView.blocks[s]!.id);
    const toView = this.text.view(bookId, cur);
    return this.units(bookId, cur)
      .filter((u) => {
        for (let s = u.startSeq; s <= u.endSeq; s++) if (!read.has(toView.blocks[s]!.id)) return false;
        return true;
      })
      .map((u) => u.id);
  }

  private units(bookId: string, version: string): { id: string; startSeq: number; endSeq: number }[] {
    return this.db
      .prepare(`SELECT id, start_seq, end_seq FROM units WHERE book_id = ? AND content_version = ? ORDER BY ordinal`)
      .all(bookId, version)
      .map((u) => {
        const r = u as { id: string; start_seq: number; end_seq: number };
        return { id: r.id, startSeq: r.start_seq, endSeq: r.end_seq };
      });
  }

  /** A point of `loc` in `version`, carried down to the current version; undefined when that fails. */
  private pointIn(bookId: string, loc: Locator, version: string, cur: string): Point | undefined {
    const p = this.text.toPoint(bookId, loc, version);
    if (version === cur) return p;
    return this.text.remapPoint(bookId, version, cur, p, "down");
  }

  /** Validate the content version a request names; unknown versions are refused (B12). */
  private versionOf(bookId: string, v: unknown): string {
    if (typeof v !== "string" || !v) throw problems.validation([{ path: "contentVersion", code: "required" }]);
    try {
      return this.text.version(bookId, v);
    } catch (e) {
      if (e instanceof TextError) throw readingProblems.unknownContentVersion();
      throw e;
    }
  }

  // ---- Reports (SYNC-21 to SYNC-23, SYNC-26 to SYNC-29) ----

  report(
    w: ReadingWriter,
    bookId: string,
    req: { contentVersion?: unknown; basis?: unknown; reports?: unknown; position?: unknown },
  ): { state: Envelope; results: ReportResult[]; position: "applied" | "conflict" | "none" | "kept" | "stale" } {
    const version = this.versionOf(bookId, req.contentVersion);
    const basis = basisFrom(req.basis);
    const reports = req.reports ?? [];
    if (!Array.isArray(reports) || reports.length > maxReports)
      throw problems.validation([{ path: "reports", code: "invalid" }]);
    const pos = req.position as { baseRevision?: unknown; locator?: unknown; visibleRange?: unknown } | undefined;
    if (pos !== undefined) {
      const fields: FieldError[] = [];
      if (!pos || typeof pos !== "object") fields.push({ path: "position", code: "invalid" });
      else {
        if (!Number.isInteger(pos.baseRevision)) fields.push({ path: "position.baseRevision", code: "required" });
        if (!isLocator(pos.locator)) fields.push({ path: "position.locator", code: "invalid" });
        if (pos.visibleRange !== undefined && !isRange(pos.visibleRange))
          fields.push({ path: "position.visibleRange", code: "invalid" });
      }
      if (fields.length) throw problems.validation(fields);
    }

    const out = transaction(this.db, () => {
      const now = this.clock.now();
      const before = this.current(w, bookId);
      const base = before.env.revision;
      // A batch captured in an earlier pass, or before "Move my progress back", applies nothing (SYNC-25a):
      // never rebase reading across a reset. The device gets the current state and moves on from it.
      if (this.stale(w, bookId, before.body, basis)) {
        const results: ReportResult[] = (reports as { reportId?: unknown }[]).map((r) => ({
          reportId: typeof r?.reportId === "string" ? r.reportId : "",
          status: "rejected",
          reason: "stale-basis",
        }));
        return {
          state: before.env,
          results,
          position: pos ? ("stale" as const) : ("none" as const),
          changed: before.changed,
        };
      }
      const cur = this.text.currentVersion(bookId);
      // Reading state (and the first pass) is created only by reading or by a position, never by a batch
      // of jumps or of nothing (B6): such a request must not make the book count as read.
      const reads = (reports as { kind?: unknown }[]).some((r) => r?.kind === "span") || pos !== undefined;
      const ensured = reads ? this.ensure(w, bookId) : before;
      const body = ensured.body;
      let env = ensured.env;
      const next: ReadingStateBody = { ...body, reachedUnits: [...body.reachedUnits] };
      // The stored state is on the current version unless carrying it forward failed (B12): then nothing moves.
      const stateUsable = next.contentVersion === cur;
      let changed = env.revision !== base;
      const results: ReportResult[] = [];
      const units = this.units(bookId, cur);
      const start = this.text.startPoint(bookId, cur);

      for (const raw of reports as unknown[]) {
        const r = raw as { reportId?: unknown; kind?: unknown; from?: unknown; to?: unknown; via?: unknown };
        const reportId = typeof r?.reportId === "string" ? r.reportId : "";
        if (!reportIdPattern.test(reportId)) {
          results.push({ reportId, status: "rejected", reason: "invalid-report-id" });
          continue;
        }
        if (
          (r.kind !== "span" && r.kind !== "jump") ||
          (r.via !== "reading" && r.via !== "listening") ||
          !isLocator(r.from) ||
          !isLocator(r.to)
        ) {
          results.push({ reportId, status: "rejected", reason: "invalid-report" });
          continue;
        }
        const seen = this.db
          .prepare(`INSERT OR IGNORE INTO processed_reports (user_id, report_id, processed_at) VALUES (?, ?, ?)`)
          .run(w.userId, reportId, now.toISOString());
        if (seen.changes === 0) {
          results.push({ reportId, status: "duplicate" });
          continue;
        }
        if (r.kind === "jump") {
          // Jumps never move the frontier (B6); the position moves with `position`.
          results.push({ reportId, status: "applied", advanced: false });
          continue;
        }
        let from: Point | undefined;
        let to: Point | undefined;
        try {
          from = this.pointIn(bookId, r.from, version, cur);
          to = this.pointIn(bookId, r.to, version, cur);
        } catch (e) {
          if (e instanceof TextError && e.code !== "no-remap-path") {
            results.push({ reportId, status: "rejected", reason: "invalid-locator" });
            continue;
          }
          from = to = undefined;
        }
        if (!from || !to || !stateUsable) {
          this.log.warn("a reading report could not be carried to the current content version", {
            code: "reading.remap-failed",
            bookId,
            from: version,
            to: cur,
          });
          results.push({ reportId, status: "applied", advanced: false, reason: "remap-failed" });
          continue;
        }
        if (comparePoints(to, from) < 0) {
          results.push({ reportId, status: "rejected", reason: "backwards-span" });
          continue;
        }
        // Reached units (SYNC-28): every unit the span overlaps is reached, wherever the frontier is.
        for (const u of units) {
          const inside = from.seq <= u.endSeq && to.seq >= u.startSeq;
          if (inside && !next.reachedUnits.includes(u.id)) {
            next.reachedUnits.push(u.id);
            changed = true;
          }
        }
        // The frontier (SYNC-23): a span that starts at or before it, plus the tolerance, advances it.
        const frontier = next.frontier ? this.text.toPoint(bookId, next.frontier, cur) : start;
        const startsInReach =
          this.text.countingAt(bookId, from, cur) <= this.text.countingAt(bookId, frontier, cur) + this.toleranceChars;
        let advanced = false;
        if (startsInReach && comparePoints(to, frontier) > 0) {
          next.frontier = this.text.locatorOf(bookId, to, cur);
          next.frontierPercent = this.text.percentAt(bookId, to, cur);
          advanced = changed = true;
        }
        this.recordSession(w, bookId, next.passId!, r.via, cur, from, to);
        results.push({ reportId, status: "applied", advanced });
      }

      // Position (SYNC-29): applied only on the revision the device last saw, so a device that is not the
      // one being read on cannot overwrite a newer position. The client rebases while the book is open.
      let position: "applied" | "conflict" | "none" | "kept" | "stale" = "none";
      if (pos) {
        if (pos.baseRevision !== base) position = "conflict";
        else if (!stateUsable) {
          // The state is still on an older version it could not leave; never mix versions in one body (B12).
          position = "kept";
          this.log.warn("a position was not stored: the reading state is on a content version it could not leave", {
            code: "reading.remap-failed",
            bookId,
          });
        } else {
          try {
            const sent = pos.locator as Locator;
            // Validate in the version it was sent in, then carry it down to the current one.
            this.text.toPoint(bookId, sent, version);
            const loc = version === cur ? sent : this.text.remapLocator(bookId, version, cur, sent, "down");
            if (!loc) position = "kept";
            else {
              next.position = loc;
              next.visibleRange = version === cur && pos.visibleRange ? (pos.visibleRange as TextRange) : null;
              position = "applied";
              changed = true;
            }
          } catch (e) {
            if (!(e instanceof TextError)) throw e;
            if (e.code === "no-remap-path") position = "kept";
            else throw readingProblems.invalidLocator();
          }
          if (position === "kept") {
            this.log.warn("a position could not be carried to the current content version; kept the last known", {
              code: "reading.remap-failed",
              bookId,
            });
          }
        }
      }
      if (changed && JSON.stringify(next) !== JSON.stringify(body)) {
        env = this.sync.serverUpdate(w, "readingState", env.id, env.revision, next as unknown as Body);
      }
      return { state: env, results, position, changed };
    });
    if (out.changed) this.sync.notify(w.userId);
    return { state: out.state, results: out.results, position: out.position };
  }

  /** Grow the open session on this device, or start one (SYNC-25b). */
  private recordSession(
    w: ReadingWriter,
    bookId: string,
    passId: string,
    medium: "reading" | "listening",
    version: string,
    from: Point,
    to: Point,
  ): void {
    const now = this.clock.now();
    // A session never spans a change of the log switch, so reading done while it was off never shows (SRV-39a).
    const logged = this.settings.get("activity.logEnabled") ? 1 : 0;
    const open = this.db
      .prepare(
        `SELECT id, from_seq, from_offset, to_seq, to_offset FROM reading_sessions
         WHERE user_id = ? AND book_id = ? AND pass_id = ? AND medium = ? AND content_version = ?
           AND session_ref IS ? AND ended_at >= ? AND logged = ?
         ORDER BY ended_at DESC LIMIT 1`,
      )
      .get(
        w.userId,
        bookId,
        passId,
        medium,
        version,
        w.sessionRef,
        new Date(now.getTime() - sessionGapMs).toISOString(),
        logged,
      ) as { id: string; from_seq: number; from_offset: number; to_seq: number; to_offset: number } | undefined;
    if (open) {
      const a = { seq: open.from_seq, offset: open.from_offset };
      const b = { seq: open.to_seq, offset: open.to_offset };
      const lo = comparePoints(from, a) < 0 ? from : a;
      const hi = comparePoints(to, b) > 0 ? to : b;
      this.db
        .prepare(
          `UPDATE reading_sessions SET ended_at = ?, from_seq = ?, from_offset = ?, to_seq = ?, to_offset = ?,
             from_percent = ?, to_percent = ? WHERE id = ?`,
        )
        .run(
          now.toISOString(),
          lo.seq,
          lo.offset,
          hi.seq,
          hi.offset,
          this.text.percentAt(bookId, lo, version),
          this.text.percentAt(bookId, hi, version),
          open.id,
        );
      return;
    }
    this.db
      .prepare(
        `INSERT INTO reading_sessions (id, user_id, book_id, pass_id, device, session_ref, medium, content_version,
           started_at, ended_at, from_seq, from_offset, to_seq, to_offset, from_percent, to_percent, logged)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.newId(),
        w.userId,
        bookId,
        passId,
        w.device,
        w.sessionRef,
        medium,
        version,
        now.toISOString(),
        now.toISOString(),
        from.seq,
        from.offset,
        to.seq,
        to.offset,
        this.text.percentAt(bookId, from, version),
        this.text.percentAt(bookId, to, version),
        logged,
      );
  }

  // ---- Explicit operations (SYNC-24, SYNC-25, SYNC-25a) ----

  /** "Mark as read up to here" (SYNC-24): frontier = max(frontier, point). */
  markRead(w: Writer, bookId: string, req: { contentVersion?: unknown; locator?: unknown; basis?: unknown }): Envelope {
    const version = this.versionOf(bookId, req.contentVersion);
    if (!isLocator(req.locator)) throw problems.validation([{ path: "locator", code: "invalid" }]);
    const basis = basisFrom(req.basis);
    const loc = req.locator;
    const out = transaction(this.db, () => {
      const before = this.current(w, bookId);
      if (this.stale(w, bookId, before.body, basis)) throw readingProblems.staleBasis(before.env);
      const cur = this.text.currentVersion(bookId);
      const point = this.resolve(bookId, loc, version, cur);
      const existed = this.sync.byScope(w.userId, "readingState", bookId) !== undefined;
      const ensured = this.ensure(w, bookId);
      const body = ensured.body;
      let env = ensured.env;
      if (body.contentVersion !== cur) throw readingProblems.remapFailed();
      const frontier = body.frontier ? this.text.toPoint(bookId, body.frontier, cur) : null;
      const next: ReadingStateBody = { ...body, reachedUnits: [...body.reachedUnits] };
      if (!frontier || comparePoints(point, frontier) > 0) {
        next.frontier = this.text.locatorOf(bookId, point, cur);
        next.frontierPercent = this.text.percentAt(bookId, point, cur);
      }
      for (const u of this.units(bookId, cur)) {
        if (u.startSeq <= point.seq && !next.reachedUnits.includes(u.id)) next.reachedUnits.push(u.id);
      }
      const changed = JSON.stringify(next) !== JSON.stringify(body);
      if (changed) env = this.sync.serverUpdate(w, "readingState", env.id, env.revision, next as unknown as Body);
      return { env, changed: changed || !existed };
    });
    if (out.changed) this.sync.notify(w.userId);
    return out.env;
  }

  /**
   * "Move my progress back to here" (SYNC-25): the one way a frontier decreases within a pass. Confirmed,
   * and on the revision the reader saw. Reached units after the point are removed; turns stamped past the
   * new frontier collapse because the boundary is computed from it (B5).
   */
  moveBack(
    w: Writer,
    bookId: string,
    req: { contentVersion?: unknown; locator?: unknown; baseRevision?: unknown; confirmed?: unknown },
  ): Envelope {
    if (req.confirmed !== true) throw readingProblems.confirmationRequired();
    const version = this.versionOf(bookId, req.contentVersion);
    if (!isLocator(req.locator)) throw problems.validation([{ path: "locator", code: "invalid" }]);
    if (!Number.isInteger(req.baseRevision)) throw problems.validation([{ path: "baseRevision", code: "required" }]);
    const loc = req.locator;
    const out = transaction(this.db, () => {
      const cur = this.text.currentVersion(bookId);
      const now = this.current(w, bookId);
      if (now.env.revision !== req.baseRevision) throw readingProblems.conflict(now.env);
      if (now.env.revision === 0) return now.env;
      if (now.body.contentVersion !== cur) throw readingProblems.remapFailed();
      const point = this.resolve(bookId, loc, version, cur);
      const frontier = now.body.frontier ? this.text.toPoint(bookId, now.body.frontier, cur) : null;
      if (!frontier || comparePoints(point, frontier) > 0) throw readingProblems.notBehind();
      const locator = this.text.locatorOf(bookId, point, cur);
      const next: ReadingStateBody = {
        ...now.body,
        generation: (now.body.generation ?? 0) + 1,
        frontier: locator,
        frontierPercent: this.text.percentAt(bookId, point, cur),
        position: locator,
        visibleRange: null,
        reachedUnits: now.body.reachedUnits.filter((id) => {
          const u = this.units(bookId, cur).find((x) => x.id === id);
          return u !== undefined && u.startSeq <= point.seq;
        }),
      };
      return this.sync.serverUpdate(w, "readingState", now.env.id, now.env.revision, next as unknown as Body);
    });
    this.sync.notify(w.userId);
    return out;
  }

  /**
   * "Start again" (SYNC-25, SYNC-25a): the current pass ends with its frontier and position kept on the
   * pass record, and a new pass begins from the start. Nothing is destroyed.
   */
  startAgain(w: Writer, bookId: string, req: { baseRevision?: unknown; confirmed?: unknown }): Envelope {
    if (req.confirmed !== true) throw readingProblems.confirmationRequired();
    if (!Number.isInteger(req.baseRevision)) throw problems.validation([{ path: "baseRevision", code: "required" }]);
    const out = transaction(this.db, () => {
      const now = this.current(w, bookId);
      if (now.env.revision !== req.baseRevision) throw readingProblems.conflict(now.env);
      if (now.env.revision === 0) return now.env;
      const at = this.clock.now().toISOString();
      const old = now.body.passId ? this.sync.row(w.userId, "readingPass", now.body.passId) : undefined;
      if (old && !old.deleted) {
        const passBody = JSON.parse(old.body!) as Body;
        this.sync.serverUpdate(w, "readingPass", old.id, old.revision, {
          ...passBody,
          endedAt: at,
          frontier: now.body.frontier as unknown as Body,
          position: now.body.position as unknown as Body,
          contentVersion: now.body.contentVersion,
        });
      }
      const passId = this.newId();
      this.sync.serverCreate(w, {
        type: "readingPass",
        id: passId,
        bookId,
        body: {
          bookId,
          startedAt: at,
          endedAt: null,
          label: null,
          frontier: null,
          position: null,
          contentVersion: null,
        },
      });
      const next: ReadingStateBody = {
        ...emptyState(bookId),
        passId,
        contentVersion: this.text.currentVersion(bookId),
      };
      return this.sync.serverUpdate(w, "readingState", now.env.id, now.env.revision, next as unknown as Body);
    });
    this.sync.notify(w.userId);
    return out;
  }

  /**
   * Whether something captured under `basis` belongs to an earlier pass or generation (SYNC-25a). A device
   * that never saw the book read sends a null pass: that joins the first pass, so two devices starting the
   * same book converge, but never a pass begun by "Start again" or a generation after a move back.
   */
  private stale(w: Writer, bookId: string, body: ReadingStateBody, basis: ReadingBasis): boolean {
    const generation = body.generation ?? 0;
    if (basis.passId !== null) return basis.passId !== body.passId || basis.generation !== generation;
    if (body.passId === null) return false;
    if (generation !== 0 || basis.generation !== 0) return true;
    const passes = this.db
      .prepare(`SELECT COUNT(*) AS n FROM sync_records WHERE owner_id = ? AND type = 'readingPass' AND book_id = ?`)
      .get(w.userId, bookId) as { n: number };
    return passes.n > 1;
  }

  private resolve(bookId: string, loc: Locator, version: string, cur: string): Point {
    let p: Point | undefined;
    try {
      p = this.pointIn(bookId, loc, version, cur);
    } catch (e) {
      if (!(e instanceof TextError)) throw e;
      if (e.code === "no-remap-path") throw readingProblems.remapFailed();
      throw readingProblems.invalidLocator();
    }
    if (!p) throw readingProblems.remapFailed();
    return p;
  }

  // ---- Retention ----

  /** Forget processed report ids after a week; a report resent later than that is long stale. */
  purge(activityRetentionDays: number): void {
    const now = this.clock.now().getTime();
    this.db
      .prepare(`DELETE FROM processed_reports WHERE processed_at < ?`)
      .run(new Date(now - 7 * 86_400_000).toISOString());
    this.db
      .prepare(`DELETE FROM reading_sessions WHERE ended_at < ?`)
      .run(new Date(now - activityRetentionDays * 86_400_000).toISOString());
  }
}

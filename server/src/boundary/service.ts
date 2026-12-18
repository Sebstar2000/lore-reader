// SPDX-License-Identifier: AGPL-3.0-only
// The Boundary service (boundary-and-context §4.1, B1, B12): `resolve(user, scope, mode, options, hint)`.
// It reads the stored reading state through the reading service (which carries it to the current content
// version, SYNC-26), the book's policy and the canonical text, and hands them to `computeBoundary`. A
// request's visible range may raise the reader point up to the frontier plus the tolerance; nothing here
// writes the frontier (B1). Books the user cannot access are dropped silently (BND-7).
import type { DatabaseSync } from "node:sqlite";
import type { Locator, Point, ReadingStateBody, TextRange } from "@lore/api";
import { canAccess } from "../access/books.ts";
import type { Clock } from "../determinism.ts";
import { ProblemError } from "../http/problem.ts";
import type { CanonicalText } from "../library/text.ts";
import type { Logger } from "../log/logger.ts";
import type { ReadingService } from "../sync/reading.ts";
import {
  BoundaryError,
  computeBoundary,
  type BookInput,
  type Boundary,
  type BoundaryMode,
  type BoundaryPolicy,
  type FailReason,
} from "./core.ts";
import type { TextView } from "./view.ts";

export type { Boundary, BoundaryMode } from "./core.ts";

export type Scope =
  | { bookIds: string[] }
  /** A collection's members (M23 stores collections; the boundary rule for them is here, BND-6). */
  | { collection: { kind: "series" | "author" | "list" | "comparison"; members: { bookId: string; order: number }[] } };

export interface PositionHint {
  bookId: string;
  /** The client's current visible range, or a listening point as a range of one place (BND-1). */
  range: TextRange;
  /** The content version the range is expressed in; default current. */
  contentVersion?: string;
}

export const boundaryModes: readonly BoundaryMode[] = ["follow", "furthest", "whole", "up-to-here"];

export const boundaryProblems = {
  unavailable: (reason: FailReason | null) => {
    const e = new ProblemError(
      409,
      "boundary.unavailable",
      "Can't work out where you are",
      "Lore can't work out how far you have read in this book, so it won't answer rather than risk going past it. Reopen the book and try again.",
    );
    e.extensions = { reason };
    return e;
  },
  scopeEmpty: (excluded: { bookId: string; reason: FailReason }[]) => {
    const e = new ProblemError(
      409,
      "boundary.scope-empty",
      "Nothing to ground on",
      "None of these books can be used right now.",
    );
    e.extensions = { excluded };
    return e;
  },
};

/** Maps a boundary error to its problem (one spelling per code, D25). */
export function boundaryProblem(e: unknown): ProblemError | null {
  if (!(e instanceof BoundaryError)) return null;
  return e.code === "scope-empty" ? boundaryProblems.scopeEmpty(e.excluded) : boundaryProblems.unavailable(e.reason);
}

export class BoundaryService {
  private readonly db: DatabaseSync;
  private readonly text: CanonicalText;
  private readonly reading: ReadingService;
  private readonly clock: Clock;
  private readonly log: Logger;
  private readonly toleranceChars: number;

  constructor(d: {
    db: DatabaseSync;
    text: CanonicalText;
    reading: ReadingService;
    clock: Clock;
    log: Logger;
    toleranceChars: number;
  }) {
    this.db = d.db;
    this.text = d.text;
    this.reading = d.reading;
    this.clock = d.clock;
    this.log = d.log;
    this.toleranceChars = d.toleranceChars;
  }

  private policy(bookId: string): BoundaryPolicy | null {
    const r = this.db.prepare(`SELECT policy FROM book_profiles WHERE book_id = ?`).get(bookId) as
      { policy: string } | undefined;
    return r && (r.policy === "progressive" || r.policy === "per-unit" || r.policy === "open") ? r.policy : null;
  }

  private member(
    userId: string,
    bookId: string,
    hint: PositionHint | undefined,
    order?: number,
  ): BookInput | { bookId: string; failed: FailReason } {
    let view: TextView;
    try {
      view = this.text.view(bookId);
    } catch {
      return { bookId, failed: "no-content-version" };
    }
    const body = this.reading.state({ userId, device: null }, bookId).body as unknown as ReadingStateBody;
    // The reading service could not carry the state to the current version (SYNC-26): refuse (B12).
    if (body.contentVersion && body.contentVersion !== view.contentVersion) return { bookId, failed: "remap-failed" };
    const pt = (l: Locator | null): Point | null => (l ? this.text.toPoint(bookId, l, view.contentVersion) : null);
    let frontier: Point | null;
    let position: Point | null;
    let storedRange: { start: Point; end: Point } | null;
    try {
      frontier = pt(body.frontier);
      position = pt(body.position);
      storedRange = body.visibleRange ? { start: pt(body.visibleRange.start)!, end: pt(body.visibleRange.end)! } : null;
    } catch {
      return { bookId, failed: "unresolvable-locator" };
    }
    let range: { start: Point; end: Point } | null = null;
    if (hint && hint.bookId === bookId) {
      try {
        const from = hint.contentVersion ?? view.contentVersion;
        const carry = (l: Locator, dir: "down" | "up"): Point | undefined => {
          if (from === view.contentVersion) return this.text.toPoint(bookId, l, from);
          const p = this.text.toPoint(bookId, l, from);
          return this.text.remapPoint(bookId, from, view.contentVersion, p, dir);
        };
        const s = carry(hint.range.start, "down");
        // The end rounds down too: a range never grows past what was on screen.
        const e = carry(hint.range.end, "down");
        if (s && e) range = { start: s, end: e };
      } catch {
        // A hint that does not resolve is ignored: the stored range applies (never wider than stored).
        range = null;
      }
    }
    return {
      view,
      policy: this.policy(bookId),
      frontier,
      position,
      storedRange,
      hint: range,
      reachedUnits: body.reachedUnits ?? [],
      passId: body.passId ?? null,
      toleranceChars: this.toleranceChars,
      ...(order !== undefined ? { order } : {}),
    };
  }

  /**
   * A Boundary at a given place instead of the stored reading state, for offline tools only (the admin
   * context dry run, BND-43): it answers "what would a reader here be given?" and is never used to answer
   * a reader. The user must be able to open the book.
   */
  resolveAt(
    userId: string,
    bookId: string,
    mode: BoundaryMode,
    at: { position: Point; frontier?: Point | null; reachedUnits?: string[] },
  ): Boundary {
    if (!canAccess(this.db, userId, bookId)) throw new BoundaryError("scope-empty", null);
    let view: TextView;
    try {
      view = this.text.view(bookId);
    } catch {
      throw new BoundaryError("boundary-unavailable", "no-content-version");
    }
    if (!view.valid(at.position) || (at.frontier && !view.valid(at.frontier)))
      throw new BoundaryError("boundary-unavailable", "unresolvable-locator");
    return computeBoundary({
      userId,
      mode,
      now: this.clock.now(),
      scope: "book",
      members: [
        {
          view,
          policy: this.policy(bookId),
          frontier: at.frontier === undefined ? at.position : at.frontier,
          position: at.position,
          storedRange: { start: at.position, end: at.position },
          hint: null,
          reachedUnits: at.reachedUnits ?? [],
          toleranceChars: this.toleranceChars,
        },
      ],
    });
  }

  /**
   * Computes the Boundary for a user, scope and mode (BND-1). Throws BoundaryError (`boundary-unavailable`
   * for a single book, `scope-empty` when no collection member remains); map it with `boundaryProblem`.
   */
  resolve(
    userId: string,
    scope: Scope,
    mode: BoundaryMode,
    options: { unstartedMembers?: "signpost" | "exclude" } = {},
    hint?: PositionHint,
  ): Boundary {
    const members =
      "bookIds" in scope ? scope.bookIds.map((bookId, order) => ({ bookId, order })) : scope.collection.members;
    const visible = members.filter((m) => canAccess(this.db, userId, m.bookId));
    if (visible.length === 0) throw new BoundaryError("scope-empty", null);
    const single = "bookIds" in scope && scope.bookIds.length === 1;
    const kind = single ? "book" : "collection" in scope && scope.collection.kind === "series" ? "series" : "set";
    try {
      return computeBoundary({
        userId,
        mode,
        now: this.clock.now(),
        scope: kind,
        members: visible.map((m) => this.member(userId, m.bookId, hint, kind === "series" ? m.order : undefined)),
        ...(options.unstartedMembers ? { unstartedMembers: options.unstartedMembers } : {}),
      });
    } catch (e) {
      if (e instanceof BoundaryError)
        this.log.warn("boundary refused", { code: `boundary.${e.code}`, reason: e.reason ?? undefined });
      throw e;
    }
  }
}

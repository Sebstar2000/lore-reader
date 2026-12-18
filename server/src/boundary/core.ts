// SPDX-License-Identifier: AGPL-3.0-only
// The boundary computation (boundary-and-context §4.1, B1, B2, B6, B7, B12, D02, D03): pure functions
// from stored reading state, policy, mode and an optional visible range to a Boundary value. The Boundary
// service (service.ts) loads the inputs from the database and calls `computeBoundary`; the eval harness
// calls it with fixture inputs. Nothing else may call it: the static check (static.test.ts) fails any
// reader-facing module that imports this file (BND-10, BND-20).
//
// Boundaries are unforgeable (BND-I1): only `mint` here creates one, it records each value in a private
// WeakSet and deep-freezes it, and every bounded-layer operation calls `assertBoundary` first. A copied,
// edited or hand-built object is refused, so there is no "unbounded" constant reachable from reader code.
import { createHash } from "node:crypto";
import { comparePoints, type Point } from "@lore/api";
import { notStarted, type TextView } from "./view.ts";

export type BoundaryPolicy = "progressive" | "per-unit" | "open";
export type BoundaryMode = "follow" | "furthest" | "whole" | "up-to-here";

export type FailReason = "no-content-version" | "unresolvable-locator" | "remap-failed" | "missing-policy";

export class BoundaryError extends Error {
  readonly code: "boundary-unavailable" | "scope-empty";
  readonly reason: FailReason | null;
  /** Failed or excluded members, for a collection (BND-8). */
  readonly excluded: { bookId: string; reason: FailReason }[];
  constructor(
    code: BoundaryError["code"],
    reason: FailReason | null,
    excluded: { bookId: string; reason: FailReason }[] = [],
  ) {
    super(
      code === "scope-empty"
        ? "No book in this scope has a boundary that can be computed."
        : `The boundary cannot be computed (${reason ?? "unknown"}).`,
    );
    this.name = "BoundaryError";
    this.code = code;
    this.reason = reason;
    this.excluded = excluded;
  }
}

/** One book in a Boundary (boundary-and-context §6). */
export interface BookBoundary {
  readonly bookId: string;
  readonly contentVersion: string;
  /** The reading pass the boundary was computed in (SYNC-25a); null before the first reading. */
  readonly passId: string | null;
  readonly policyApplied: BoundaryPolicy;
  /**
   * `point`: text and knowledge up to `point`. `units`: up to `point` outside units, plus the reached
   * units in full. `whole`: the whole book. `none`: nothing (a later series member, BND-6).
   */
  readonly kind: "point" | "units" | "whole" | "none";
  /** Null only for `whole` and `none`. `notStarted` (seq -1) when nothing has been read. */
  readonly point: Point | null;
  readonly unitIds: readonly string[];
  /** Always carried, so open books can flag items past it as forward (BND-5). */
  readonly readerPoint: Point;
  readonly frontier: Point;
  /** Hindsight data may be served (B4, BND-4): only when the book's boundary is whole. */
  readonly hindsight: boolean;
  /** Open policy not lowered: items past the reader point are served, flagged `forward` (D02). */
  readonly signpostForward: boolean;
  /** An open-policy member of a collection the reader has not started (BND-6). */
  readonly unstarted: boolean;
  readonly label: string;
}

export interface Boundary {
  readonly key: string;
  readonly mode: BoundaryMode;
  readonly userId: string;
  readonly computedAt: string;
  readonly books: readonly BookBoundary[];
  /** Collection members left out because their boundary failed (BND-8), named for the notice. */
  readonly excluded: readonly { bookId: string; reason: FailReason }[];
}

const minted = new WeakSet<object>();

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** Refuses anything that `computeBoundary` did not create (BND-10, BND-I1). */
export function assertBoundary(b: unknown): asserts b is Boundary {
  if (!b || typeof b !== "object" || !minted.has(b)) throw new TypeError("not a Boundary from the boundary service");
}

/** The entry for one book, or throws when the boundary does not include it. */
export function bookIn(b: Boundary, bookId: string): BookBoundary {
  assertBoundary(b);
  const e = b.books.find((x) => x.bookId === bookId);
  if (!e) throw new TypeError("the book is not in this boundary");
  return e;
}

/** The inputs for one book, loaded by the service (or a fixture). Points are already in `view`'s version. */
export interface BookInput {
  view: TextView;
  policy: BoundaryPolicy | null;
  /** Stored frontier; null when not started. */
  frontier: Point | null;
  /** Start of the stored visible range (the resume point). */
  position: Point | null;
  /** Visible range of the latest stored position report. */
  storedRange: { start: Point; end: Point } | null;
  /** A visible range or listening point the request carries (BND-1); never moves the frontier. */
  hint: { start: Point; end: Point } | null;
  reachedUnits: readonly string[];
  toleranceChars: number;
  /** The current reading pass (SYNC-25a); absent or null before the first reading. */
  passId?: string | null;
  /** Order in a series collection (BND-6). */
  order?: number;
}

export interface ComputeInput {
  userId: string;
  mode: BoundaryMode;
  now: Date;
  members: (BookInput | { bookId: string; failed: FailReason })[];
  /** `book` for a single-book scope; collections apply BND-6 and BND-8. */
  scope: "book" | "series" | "set";
  unstartedMembers?: "signpost" | "exclude";
}

/**
 * The reader point (BND-2, glossary): with frontier F, tolerance T and visible range [s, e], min(e, F+T)
 * when s <= F+T, and F otherwise, comparing counting characters (SO2). Points in apparatus round down
 * first (B6). Without a range it is F. A reader who went back is bounded at the end of what is on screen.
 */
export function readerPoint(
  view: TextView,
  frontier: Point,
  range: { start: Point; end: Point } | null,
  toleranceChars: number,
): Point {
  if (!range) return frontier;
  const s = view.roundDown(range.start);
  const e = view.roundDown(range.end);
  if (comparePoints(e, s) < 0) return frontier;
  const limit = view.countingAt(frontier) + toleranceChars;
  if (view.countingAt(s) > limit) return frontier;
  return view.countingAt(e) <= limit ? e : view.pointAtCounting(limit);
}

const maxPoint = (a: Point, b: Point): Point => (comparePoints(a, b) >= 0 ? a : b);

function label(view: TextView, kind: BookBoundary["kind"], point: Point | null, unitIds: readonly string[]): string {
  if (kind === "whole") return "Whole book";
  if (kind === "none") return "Not included yet";
  const units = unitIds.length;
  const unitWord = (() => {
    const k = view.unit(unitIds[0] ?? "")?.kind ?? "unit";
    return `${k.replace(/-/g, " ")}s`;
  })();
  if (!point || point.seq < 0) return units ? `Only the ${unitWord} you've reached` : "Not started yet";
  const s = view.section(point.seq);
  const name = s?.title?.trim() || `section ${(s?.ordinal ?? 0) + 1}`;
  return units ? `Grounded to ${name} and the ${unitWord} you've reached` : `Grounded to ${name}`;
}

function bookBoundary(input: BookInput, mode: BoundaryMode): Omit<BookBoundary, "unstarted"> {
  const { view } = input;
  if (!input.policy) throw new BoundaryError("boundary-unavailable", "missing-policy");
  const frontier = input.frontier ? view.roundDown(input.frontier) : notStarted;
  const range =
    input.hint ?? input.storedRange ?? (input.position ? { start: input.position, end: input.position } : null);
  const rp = readerPoint(view, frontier, range, input.toleranceChars);
  const base = {
    bookId: view.bookId,
    contentVersion: view.contentVersion,
    passId: input.passId ?? null,
    readerPoint: rp,
    frontier,
  };
  const policy = input.policy;
  const whole = (signpost: boolean): Omit<BookBoundary, "unstarted"> => ({
    ...base,
    policyApplied: policy,
    kind: "whole",
    point: null,
    unitIds: [],
    hindsight: true,
    signpostForward: signpost,
    label: label(view, "whole", null, []),
  });
  if (mode === "whole") return whole(false);
  if (policy === "open" && mode !== "up-to-here") return whole(true);
  const point = mode === "furthest" ? maxPoint(frontier, rp) : rp;
  if (policy === "per-unit" && mode !== "up-to-here") {
    // BND-3: reached = in reachedUnits, or the stored position is inside it. A request's own range
    // never reaches a unit: it may raise the reader point only up to the frontier plus the tolerance.
    const known = new Set(view.units.map((u) => u.id));
    const reached = new Set(input.reachedUnits.filter((u) => known.has(u)));
    const here = input.position ? view.unitAt(input.position) : undefined;
    if (here) reached.add(here.id);
    const unitIds = [...reached].sort();
    return {
      ...base,
      policyApplied: policy,
      kind: "units",
      point,
      unitIds,
      hindsight: false,
      signpostForward: false,
      label: label(view, "units", point, unitIds),
    };
  }
  return {
    ...base,
    // up-to-here treats per-unit and open as progressive (BND-2).
    policyApplied: mode === "up-to-here" ? "progressive" : policy,
    kind: "point",
    point,
    unitIds: [],
    hindsight: false,
    signpostForward: false,
    label: label(view, "point", point, []),
  };
}

/** "Started" (BND-6): the frontier is past the start of the first counting block (B6: opening is not reading). */
function started(input: BookInput): boolean {
  const f = input.frontier ? input.view.roundDown(input.frontier) : notStarted;
  return input.view.firstCounting >= 0 && comparePoints(f, { seq: input.view.firstCounting, offset: 0 }) > 0;
}

function keyOf(userId: string, mode: BoundaryMode, books: readonly BookBoundary[]): string {
  const h = createHash("sha256");
  h.update(
    JSON.stringify([
      userId,
      mode,
      books.map((b) => [
        b.bookId,
        b.contentVersion,
        b.policyApplied,
        b.kind,
        b.point,
        b.unitIds,
        b.readerPoint,
        b.unstarted,
        b.hindsight,
        b.signpostForward,
      ]),
    ]),
  );
  return `bnd_${h.digest("base64url").slice(0, 32)}`;
}

function mint(v: Omit<Boundary, "key">): Boundary {
  const b: Boundary = { key: keyOf(v.userId, v.mode, v.books), ...v };
  deepFreeze(b);
  minted.add(b);
  return b;
}

/**
 * Computes a Boundary (BND-1 to BND-9). For a single-book scope a failed book refuses the request with
 * `boundary-unavailable`; in a collection it is excluded and named, and `scope-empty` is thrown when no
 * member remains (BND-8, BD-5). Inaccessible books never reach here (the service drops them, BND-7).
 */
export function computeBoundary(input: ComputeInput): Boundary {
  const excluded: { bookId: string; reason: FailReason }[] = [];
  const ok: { input: BookInput; entry: Omit<BookBoundary, "unstarted"> }[] = [];
  for (const m of input.members) {
    if ("failed" in m) {
      if (input.scope === "book") throw new BoundaryError("boundary-unavailable", m.failed);
      excluded.push({ bookId: m.bookId, reason: m.failed });
      continue;
    }
    try {
      ok.push({ input: m, entry: bookBoundary(m, input.mode) });
    } catch (e) {
      if (!(e instanceof BoundaryError) || input.scope === "book") throw e;
      excluded.push({ bookId: m.view.bookId, reason: e.reason ?? "missing-policy" });
    }
  }
  let books: BookBoundary[] = ok.map(({ entry }) => ({ ...entry, unstarted: false }));
  if (input.scope !== "book") {
    // Series: a member later than the furthest one started contributes nothing unless whole (BND-6).
    let furthest = -Infinity;
    if (input.scope === "series" && input.mode !== "whole")
      for (const { input: i } of ok) if (started(i)) furthest = Math.max(furthest, i.order ?? 0);
    // With nothing started yet, the first member still counts: a reader opening book one is in it.
    if (furthest === -Infinity && ok.length) furthest = Math.min(...ok.map(({ input: i }) => i.order ?? 0));
    books = ok.flatMap(({ input: i, entry }): BookBoundary[] => {
      const unstarted = i.policy === "open" && !started(i);
      if (input.scope === "series" && input.mode !== "whole" && (i.order ?? 0) > furthest && !started(i)) {
        return [
          {
            ...entry,
            kind: "none",
            point: null,
            unitIds: [],
            hindsight: false,
            signpostForward: false,
            unstarted,
            label: label(i.view, "none", null, []),
          },
        ];
      }
      if (unstarted && input.unstartedMembers === "exclude") return [];
      return [{ ...entry, unstarted }];
    });
    if (books.length === 0) throw new BoundaryError("scope-empty", null, excluded);
  }
  return mint({
    mode: input.mode,
    userId: input.userId,
    computedAt: input.now.toISOString(),
    books,
    excluded,
  });
}

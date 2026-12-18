// SPDX-License-Identifier: MPL-2.0
// The sync protocol's shared shapes and pure merge functions (sync-and-offline §6, §7.1). The server and
// every client engine use the same merges, checked against the shared vectors in api/sync/ (SD2), so the
// web and Swift engines resolve a conflict the same way.
import type { Locator, TextRange } from "./canonical.ts";

/** Field values in a record body are JSON. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Body = Record<string, Json>;

/** One synced record as the feed and push results carry it (data model §11). */
export interface Envelope {
  type: string;
  id: string;
  ownerId: string;
  revision: number;
  deleted: boolean;
  /** Server time, for display only, never for ordering (SYNC-I2). */
  updatedAt: string;
  changedByDevice?: string;
  /** Absent on tombstones (SYNC-7). */
  body?: Body;
  /** Earlier versions of free-text fields that lost a conflict (Release 1 `keep-both`, §7.2). */
  history?: HistoryEntry[];
}

export interface HistoryEntry {
  field: string;
  text: Json;
  /** The revision that text belonged to, and the device that wrote it. */
  revision: number;
  device?: string;
  at: string;
}

export type Op = "create" | "update" | "delete";

export interface Mutation {
  mutationId: string;
  type: string;
  id: string;
  op: Op;
  /** Required on update and delete (SYNC-4); there is no write path without it (RL5). */
  baseRevision?: number;
  /** Fields to set; absent fields are untouched (SYNC-6). */
  set?: Body;
  /** Fields to remove explicitly (SYNC-6). */
  clear?: string[];
  /**
   * After a conflict, the revision the client first edited. Free-text fields changed on the server since
   * then keep the losing text in the record's history (Release 1 `keep-both`).
   */
  rebasedFrom?: number;
}

export type MutationStatus = "applied" | "conflict" | "rejected";

export interface MutationResult {
  mutationId: string;
  status: MutationStatus;
  record?: Envelope;
  reason?: string;
  permanent?: boolean;
}

export type MergeStrategy = "rebase" | "keep-both" | "set-merge" | "server-only";

/** The local side of a conflicted record: the base the client edited and its working copy. */
export interface LocalEdit {
  base: Body;
  working: Body;
}

/** A patch: what to set and what to clear. */
export interface Patch {
  set: Body;
  clear: string[];
}

const same = (a: Json | undefined, b: Json | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The patch that turns `base` into `working`; fields the client did not touch are absent (SYNC-6). */
export function diff(base: Body, working: Body, strategies: Record<string, MergeStrategy> = {}): Patch {
  const set: Body = {};
  const clear: string[] = [];
  for (const k of new Set([...Object.keys(base), ...Object.keys(working)])) {
    if (strategies[k] === "server-only") continue;
    if (same(base[k], working[k])) continue;
    if (!(k in working)) clear.push(k);
    else set[k] = working[k]!;
  }
  return { set, clear: clear.sort() };
}

/** Adds and removes in `working` relative to `base`, applied to `server` (a set, kept in order). */
export function setMerge(base: Json[], working: Json[], server: Json[]): Json[] {
  const key = (x: Json): string => JSON.stringify(x);
  const baseKeys = new Set(base.map(key));
  const workKeys = new Set(working.map(key));
  const removed = new Set([...baseKeys].filter((k) => !workKeys.has(k)));
  const out = server.filter((x) => !removed.has(key(x)));
  const have = new Set(out.map(key));
  for (const x of working) {
    const k = key(x);
    if (!baseKeys.has(k) && !have.has(k)) {
      out.push(x);
      have.add(k);
    }
  }
  return out;
}

/**
 * Rebase a local edit onto the server's record after `conflict`: the fields the client changed are
 * reapplied, by each field's strategy, and everything else follows the server. Returns the patch to push
 * with the server's revision as the new base. `rebase` and `keep-both` fields take the local value (the
 * server keeps the losing text in history for `keep-both`); `set-merge` fields merge adds and removes;
 * `server-only` fields are never sent.
 */
export function rebase(local: LocalEdit, server: Body, strategies: Record<string, MergeStrategy> = {}): Patch {
  const mine = diff(local.base, local.working, strategies);
  const set: Body = {};
  for (const [k, v] of Object.entries(mine.set)) {
    const s = strategies[k] ?? "rebase";
    if (s === "set-merge" && Array.isArray(v)) {
      const b = local.base[k];
      const srv = server[k];
      const merged = setMerge(Array.isArray(b) ? b : [], v, Array.isArray(srv) ? srv : []);
      if (!same(merged, srv)) set[k] = merged;
    } else if (!same(v, server[k])) {
      set[k] = v;
    }
  }
  const clear = mine.clear.filter((k) => k in server);
  return { set, clear };
}

/** Apply a patch to a body (what the server does for an applied update). */
export function applyPatch(body: Body, patch: Patch): Body {
  const cleared = new Set(patch.clear);
  return Object.fromEntries(Object.entries({ ...body, ...patch.set }).filter(([k]) => !cleared.has(k)));
}

// ---- Reading state (sync-and-offline §4.3) ----

/** The server's reading state for one book and the reader's current pass (data model §6). */
export interface ReadingStateBody {
  bookId: string;
  /** Null until the reader first reads: a book with no reading state is "not started" (B12). */
  passId: string | null;
  /**
   * Bumped by "Move my progress back to here"; a new pass starts at 0. Reports, positions and mark-read carry
   * the pass and generation they were captured under, so one captured before a reset never lands after it
   * (SYNC-25a). Bodies stored before this field existed read as 0.
   */
  generation?: number;
  contentVersion: string | null;
  /** The start of the visible range of the latest position the reader's device reported. */
  position: Locator | null;
  visibleRange: TextRange | null;
  /** What the reader has read in this pass; server-computed (B1, SYNC-I6). */
  frontier: Locator | null;
  /** Units reached by reading inside them or by mark-as-read (SYNC-28). */
  reachedUnits: string[];
  /** Percentage of counting text up to the frontier, for display. */
  frontierPercent: number;
}

/** The pass and generation a report or mark-read was captured under (SYNC-25a). */
export interface ReadingBasis {
  passId: string | null;
  generation: number;
}

/** The basis of a reading state as a client holds it. */
export function basisOf(body: ReadingStateBody): ReadingBasis {
  return { passId: body.passId, generation: body.generation ?? 0 };
}

export type ReportKind = "span" | "jump";
export type ReportVia = "reading" | "listening";

/** One reading movement (SYNC-21): a span read in order, or a jump. */
export interface ReadingReport {
  reportId: string;
  kind: ReportKind;
  from: Locator;
  to: Locator;
  via: ReportVia;
}

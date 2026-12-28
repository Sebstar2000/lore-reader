// SPDX-License-Identifier: AGPL-3.0-only
// Highlights, notes and bookmarks (annotations-and-notebook §4, NOTE-1 to NOTE-14, NOTE-28). Annotations
// and tags are synced record types: clients create and edit them through the one sync engine (NOTE-42),
// and this module adds only what the server owns: anchors resolved and re-anchored against the book's
// current content version (NOTE-8, NOTE-12), the re-anchoring job, and the per-book list.
//
// Rules this file keeps: nothing is ever dropped or hidden by re-anchoring (P3, NOTE-I2); an orphaned
// anchor is never painted and a fuzzy one is never promoted without the reader (NOTE-I1); the owner comes
// from the session (P1); no note text or quote is logged (NOTE-39).
import type { DatabaseSync } from "node:sqlite";
import {
  type AnchorStatus,
  ANNOTATION_KINDS,
  type AnnotationAnchor,
  type AnnotationKind,
  type Body,
  HIGHLIGHT_COLOURS,
  type HistoryEntry,
  type Json,
  type Locator,
  needsRepair,
  normaliseTagName,
  type TextRange,
} from "@lore/api";
import { accessibleBookSql, canAccess } from "../access/books.ts";
import { transaction } from "../db/database.ts";
import type { Logger } from "../log/logger.ts";
import type { Anchor, RemapOptions } from "../library/remap.ts";
import { anchorSources } from "../library/imports.ts";
import { CanonicalText, TextError } from "../library/text.ts";
import type { PrepareInput, RecordType } from "../sync/registry.ts";
import type { SyncService } from "../sync/service.ts";

export const limits = {
  /** Longest stored quote and note text, in UTF-16 code units. */
  exact: 20_000,
  noteText: 20_000,
  title: 200,
  tagsPerItem: 50,
  tagName: 60,
  /** Annotations re-anchored per transaction (the job commits and can resume between batches, RL4). */
  batch: 200,
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;

// ---- Anchors ----

type Resolved =
  | {
      anchor: AnnotationAnchor;
      status: AnchorStatus;
      confidence: number | null;
      /** The anchor as given, when the result moved away from it. */
      from: AnnotationAnchor | null;
      checkedVersion: string;
    }
  | { reject: string };

function isLocator(v: unknown): v is Locator {
  const l = v as Locator | null;
  return (
    typeof l === "object" &&
    l !== null &&
    typeof l.blockId === "string" &&
    ID.test(l.blockId) &&
    Number.isInteger(l.offset) &&
    l.offset >= 0 &&
    l.offset <= 10_000_000
  );
}

/** The anchor's shape (NOTE-7), or undefined when it is malformed (`invalid-anchor`, §6.1). */
export function parseAnchor(v: Json | undefined): AnnotationAnchor | undefined {
  const a = v as Partial<AnnotationAnchor> | null | undefined;
  if (typeof a !== "object" || a === null || Array.isArray(a)) return undefined;
  if (typeof a.contentVersion !== "string" || !ID.test(a.contentVersion)) return undefined;
  const r = a.range as Partial<TextRange> | undefined;
  if (typeof r !== "object" || r === null || !isLocator(r.start) || !isLocator(r.end)) return undefined;
  const q = a.quote as Record<string, unknown> | undefined;
  if (typeof q !== "object" || q === null || typeof q["exact"] !== "string") return undefined;
  if ((q["exact"] as string).length > limits.exact) return undefined;
  for (const k of ["prefix", "suffix"]) {
    if (q[k] !== undefined && (typeof q[k] !== "string" || (q[k] as string).length > 64)) return undefined;
  }
  return {
    contentVersion: a.contentVersion,
    range: {
      start: { blockId: r.start.blockId, offset: r.start.offset },
      end: { blockId: r.end.blockId, offset: r.end.offset },
    },
    quote: {
      exact: q["exact"] as string,
      ...(typeof q["prefix"] === "string" ? { prefix: q["prefix"] } : {}),
      ...(typeof q["suffix"] === "string" ? { suffix: q["suffix"] } : {}),
    },
  };
}

const collapsed = (r: TextRange): boolean => r.start.blockId === r.end.blockId && r.start.offset === r.end.offset;

/**
 * Resolve anchors against the book's current content version (NOTE-8, NOTE-12). An anchor made against a
 * version the server has never seen is stored as orphaned, never refused; a range that does not fit the
 * version it names is refused as `invalid-anchor`. Where the version's text is stored, the quote is built
 * from it (the same `makeSelector` everywhere, NOTE-7).
 */
export function resolveAnchors(
  text: CanonicalText,
  bookId: string,
  items: { anchor: AnnotationAnchor; kind: AnnotationKind }[],
  opts: RemapOptions = {},
): Resolved[] {
  let current: string;
  try {
    current = text.currentVersion(bookId);
  } catch {
    // A book without text (deleted): nothing to resolve against, nothing lost.
    return items.map((i) => ({
      anchor: i.anchor,
      status: "orphaned" as const,
      confidence: null,
      from: null,
      checkedVersion: "",
    }));
  }
  const out: Resolved[] = new Array(items.length);
  // Normalise each anchor in its own version, then remap per source version in one pass.
  const groups = new Map<string, { i: number; anchor: AnnotationAnchor; remap: Anchor; bookmark: boolean }[]>();
  items.forEach((item, i) => {
    const a = item.anchor;
    const bookmark = item.kind === "bookmark";
    if (bookmark !== collapsed(a.range)) {
      out[i] = { reject: "invalid-anchor" };
      return;
    }
    const known = text.hasVersion(bookId, a.contentVersion);
    if (known === "unknown") {
      out[i] = { anchor: a, status: "orphaned", confidence: null, from: null, checkedVersion: current };
      return;
    }
    let anchor = a;
    let remap: Anchor = { range: a.range, selector: a.quote };
    if (known === "stored") {
      try {
        if (bookmark) {
          const run = text.runAt(bookId, a.range.start, a.contentVersion);
          anchor = { ...a, quote: run.selector };
          remap = { range: run.range, selector: run.selector };
        } else {
          const t = text.textOf(bookId, a.range, a.contentVersion);
          if (t.length === 0 || t.length > limits.exact)
            throw new TextError("offset-out-of-range", "empty or too long");
          anchor = { ...a, quote: text.makeSelector(bookId, a.range, a.contentVersion) };
          remap = { range: a.range, selector: anchor.quote };
        }
      } catch (e) {
        if (e instanceof TextError) {
          out[i] = { reject: "invalid-anchor" };
          return;
        }
        throw e;
      }
    }
    if (a.contentVersion === current) {
      out[i] = { anchor, status: "exact", confidence: null, from: null, checkedVersion: current };
      return;
    }
    const list = groups.get(a.contentVersion) ?? [];
    list.push({ i, anchor, remap, bookmark });
    groups.set(a.contentVersion, list);
  });
  for (const [from, list] of groups) {
    let results;
    try {
      results = text.remap(
        bookId,
        from,
        current,
        list.map((x) => x.remap),
        opts,
      );
    } catch (e) {
      if (!(e instanceof TextError)) throw e;
      results = list.map(() => ({ status: "orphaned" as const, score: 0, range: undefined }));
    }
    list.forEach((x, k) => {
      const r = results[k]!;
      if (r.status === "orphaned" || !r.range) {
        out[x.i] = { anchor: x.anchor, status: "orphaned", confidence: null, from: null, checkedVersion: current };
        return;
      }
      const range = x.bookmark ? { start: r.range.start, end: r.range.start } : r.range;
      const quote = x.bookmark
        ? text.runAt(bookId, range.start, current).selector
        : text.makeSelector(bookId, range, current);
      out[x.i] = {
        anchor: { contentVersion: current, range, quote },
        status: r.status,
        confidence: r.status === "fuzzy" ? Math.round(r.score * 1000) / 1000 : null,
        from: r.status === "exact" ? null : x.anchor,
        checkedVersion: current,
      };
    });
  }
  return out;
}

/** Apply a resolution to a body, keeping the reader's original anchor once it has been rewritten (NOTE-10). */
function applyResolved(body: Body, r: Exclude<Resolved, { reject: string }>, original: Json | undefined): Body {
  const next: Body = {
    ...body,
    anchor: r.anchor as unknown as Json,
    status: r.status,
    confidence: r.confidence,
    checkedVersion: r.checkedVersion,
  };
  const keep = original ?? (r.from as unknown as Json) ?? null;
  if (keep !== null) next["original"] = keep;
  return next;
}

// ---- Record types ----

/** The `annotation` record type (sync-and-offline §7.2: colour, kind, range rebase; tags set-merge; text keep-both). */
export function annotationType(text: CanonicalText): RecordType {
  return {
    name: "annotation",
    clientCreate: true,
    clientWrite: true,
    fields: {
      bookId: { kind: "string", merge: "rebase", required: true, immutable: true, max: 64 },
      kind: { kind: "string", merge: "rebase", required: true, oneOf: ANNOTATION_KINDS },
      audience: { kind: "string", merge: "rebase", immutable: true, oneOf: ["private"] },
      anchor: { kind: "json", merge: "rebase", required: true },
      colour: { kind: "string", merge: "rebase", clearable: true, oneOf: HIGHLIGHT_COLOURS },
      noteText: { kind: "string", merge: "keep-both", clearable: true, max: limits.noteText },
      title: { kind: "string", merge: "keep-both", clearable: true, max: limits.title },
      tagIds: { kind: "string[]", merge: "set-merge", clearable: true, max: limits.tagsPerItem },
      detached: { kind: "boolean", merge: "rebase", clearable: true },
      restoredFrom: { kind: "string", merge: "rebase", immutable: true, max: 64 },
      status: { kind: "string", merge: "server-only", oneOf: ["exact", "moved", "fuzzy", "orphaned"] },
      confidence: { kind: "number", merge: "server-only", nullable: true },
      original: { kind: "json", merge: "server-only", nullable: true },
      repaired: { kind: "boolean", merge: "server-only" },
      checkedVersion: { kind: "string", merge: "server-only" },
    },
    bookField: "bookId",
    maxBodyBytes: 131_072,
    prepare: (p) => prepareAnnotation(text, p),
  };
}

/**
 * The fuzzy matching one request may cause (`RemapOptions.work`), shared by everything it pushes: a push is
 * handled in one go, so what it spends is time nobody else is served. Refilled once it is done.
 */
const pushWork = 40_000_000;
let spending: { left: number } | undefined;
function requestWork(): { left: number } {
  if (!spending) {
    spending = { left: pushWork };
    setImmediate(() => (spending = undefined));
  }
  return spending;
}

function prepareAnnotation(text: CanonicalText, p: PrepareInput): { body: Body } | { reject: string } {
  let body: Body = { ...p.body };
  if (p.op === "create") body["audience"] = "private";
  const kind = body["kind"] as AnnotationKind;
  // Colour is a highlight's emphasis; notes and bookmarks have none (NOTE-1).
  if (kind === "highlight" && typeof body["colour"] !== "string") return { reject: "colour-required" };
  if (kind !== "highlight" && body["colour"] !== undefined) return { reject: "colour-not-allowed" };
  if (kind !== "bookmark" && body["title"] !== undefined) return { reject: "title-not-allowed" };
  if (Array.isArray(body["tagIds"]) && (body["tagIds"] as string[]).some((t) => !ID.test(t)))
    return { reject: "invalid:tagIds" };
  const anchor = parseAnchor(body["anchor"]);
  if (!anchor) return { reject: "invalid-anchor" };
  if (p.op === "create" || p.touched.has("anchor")) {
    // Resolving reads the book's text: never for a reader who can no longer open it (P2, NOTE-40). They
    // keep editing their note text and tags; the anchor stays as it was.
    if (!p.canAccessBook) return { reject: "no-access" };
    // The client wrote the anchor: resolve it now (NOTE-12). Writing an anchor in the current version is
    // also how the reader confirms or reattaches one (NOTE-10).
    const [r] = resolveAnchors(text, String(body["bookId"]), [{ anchor, kind }], { work: requestWork() });
    if (!r || "reject" in r) return { reject: r?.reject ?? "invalid-anchor" };
    const prev = p.previous;
    const prevStatus = prev?.["status"];
    const repairing =
      prev !== undefined && (prevStatus === "fuzzy" || prevStatus === "orphaned") && r.status === "exact";
    const original = prev?.["original"] ?? (repairing ? prev["anchor"] : undefined) ?? undefined;
    body = applyResolved(body, r, original === null ? undefined : original);
    if (repairing) {
      body["repaired"] = true;
      delete body["detached"];
    }
  } else if ((kind === "bookmark") !== collapsed(anchor.range)) {
    // A kind change must still fit the anchor: a bookmark is a point, the others are ranges.
    return { reject: "invalid-anchor" };
  }
  if (body["confidence"] === null) delete body["confidence"];
  return { body };
}

/** The `tag` record type (NOTE-28): one live tag per case-insensitive name. */
export const tagType: RecordType = {
  name: "tag",
  clientCreate: true,
  clientWrite: true,
  fields: {
    name: { kind: "string", merge: "rebase", required: true, max: limits.tagName },
    mergedInto: { kind: "string", merge: "rebase", clearable: true, max: 64 },
    normalisedName: { kind: "string", merge: "server-only" },
  },
  // A merged tag gives its name up, so it can be used again.
  scope: (b) => (typeof b["mergedInto"] === "string" ? undefined : `name:${String(b["normalisedName"] ?? "")}`),
  prepare: (p) => {
    const name = String(p.body["name"]).normalize("NFC").trim().replace(/\s+/g, " ");
    if (!name) return { reject: "invalid:name" };
    const mergedInto = p.body["mergedInto"];
    if (mergedInto !== undefined && (typeof mergedInto !== "string" || !ID.test(mergedInto)))
      return { reject: "invalid:mergedInto" };
    return { body: { ...p.body, name, normalisedName: normaliseTagName(name) } };
  },
  maxBodyBytes: 1024,
};

/**
 * SQL: the owner of the `sync_records` row can open its book. Re-anchoring builds quotes from the book's
 * text, so it skips readers who lost access (P2); their items keep their last anchor and are listed as they
 * were (NOTE-40), and are re-anchored once access returns and the job next runs.
 */
const ownerCanOpen = `EXISTS (SELECT 1 FROM books b WHERE b.id = sync_records.book_id AND b.status = 'ready'
  AND ${accessibleBookSql("b").replaceAll("?", "sync_records.owner_id")})`;

// ---- The re-import preview ----

/** Anchors made against a version, from every user, for the re-import preview's counts (LIB-42). */
export function annotationAnchorsAt(db: DatabaseSync, text: CanonicalText, bookId: string, version: string): Anchor[] {
  const rows = db
    .prepare(
      `SELECT body FROM sync_records WHERE type = 'annotation' AND book_id = ? AND deleted = 0
         AND json_extract(body, '$.anchor.contentVersion') = ? AND json_extract(body, '$.status') <> 'orphaned'`,
    )
    .all(bookId, version) as { body: string }[];
  const out: Anchor[] = [];
  for (const r of rows) {
    const b = JSON.parse(r.body) as Body;
    const a = parseAnchor(b["anchor"]);
    if (!a) continue;
    if (b["kind"] !== "bookmark") {
      out.push({ range: a.range, selector: a.quote });
      continue;
    }
    try {
      const run = text.runAt(bookId, a.range.start, version);
      out.push({ range: run.range, selector: run.selector });
    } catch {
      // Not resolvable in that version: nothing to predict.
    }
  }
  return out;
}

anchorSources.push((db, bookId, version) => annotationAnchorsAt(db, new CanonicalText(db), bookId, version));

// ---- The service: re-anchoring job, list ----

interface Row {
  owner_id: string;
  id: string;
  revision: number;
  body: string;
  meta: string;
  created_at: string;
  updated_at: string;
  book_id: string;
}

export interface ListFilters {
  kind?: string;
  colour?: string;
  tag?: string;
  status?: string;
  sort?: "book" | "date";
}

export interface ListedAnnotation {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  body: Body;
  history?: HistoryEntry[];
  /** Display numbering for the anchor (D06); null when the book is unavailable or the anchor unresolved. */
  location: {
    sectionTitle: string | null;
    chapter: number | null;
    percentage: number;
    sourcePage: string | null;
  } | null;
  /** Book order of a resolved anchor (seq, offset in the current version), for sorting. */
  point: { seq: number; offset: number } | null;
  needsRepair: boolean;
}

export interface BookNotebook {
  book: { id: string; title: string | null; available: boolean; contentVersion: string | null };
  items: ListedAnnotation[];
  counts: { total: number; needsRepair: number; status: Record<AnchorStatus, number> };
  tags: { id: string; name: string; mergedInto?: string }[];
}

export class Annotations {
  private readonly db: DatabaseSync;
  private readonly text: CanonicalText;
  private readonly sync: SyncService;
  private readonly log: Logger;

  constructor(d: { db: DatabaseSync; text: CanonicalText; sync: SyncService; log: Logger }) {
    this.db = d.db;
    this.text = d.text;
    this.sync = d.sync;
    this.log = d.log;
  }

  /**
   * Re-anchor every live annotation of a book that was last resolved against another version (NOTE-8). A
   * job in batches: each batch commits on its own, and the job picks up where it stopped (RL4) because
   * each record says which version it was checked against. Returns counts per status, no content.
   */
  reanchorBook(bookId: string): Record<AnchorStatus, number> {
    const counts: Record<AnchorStatus, number> = { exact: 0, moved: 0, fuzzy: 0, orphaned: 0 };
    let current: string;
    try {
      current = this.text.currentVersion(bookId);
    } catch {
      return counts;
    }
    const owners = new Set<string>();
    for (;;) {
      const done = transaction(this.db, () => {
        const rows = this.db
          .prepare(
            `SELECT owner_id, id, revision, body, meta, created_at, updated_at, book_id FROM sync_records
             WHERE type = 'annotation' AND book_id = ? AND deleted = 0
               AND COALESCE(json_extract(body, '$.checkedVersion'), '') <> ? AND ${ownerCanOpen}
             ORDER BY owner_id, id LIMIT ?`,
          )
          .all(bookId, current, limits.batch) as unknown as Row[];
        if (rows.length === 0) return true;
        const bodies = rows.map((r) => JSON.parse(r.body) as Body);
        const parsed = bodies.map((b) => parseAnchor(b["anchor"]));
        const resolved = resolveAnchors(
          this.text,
          bookId,
          bodies.map((b, i) => ({
            // A stored anchor is always well formed; a damaged one is kept and reported orphaned.
            anchor: parsed[i] ?? {
              contentVersion: "",
              range: { start: { blockId: "x", offset: 0 }, end: { blockId: "x", offset: 0 } },
              quote: { exact: "" },
            },
            kind: b["kind"] as AnnotationKind,
          })),
        );
        rows.forEach((row, i) => {
          const body = bodies[i]!;
          let r = resolved[i]!;
          if ("reject" in r || !parsed[i]) {
            r = {
              anchor: parsed[i] ?? (body["anchor"] as unknown as AnnotationAnchor),
              status: "orphaned",
              confidence: null,
              from: null,
              checkedVersion: current,
            };
          }
          // A fuzzy match the reader has not confirmed stays fuzzy: only the reader promotes it (NOTE-I1).
          if (body["status"] === "fuzzy" && (r.status === "exact" || r.status === "moved")) {
            r = { ...r, status: "fuzzy", confidence: (body["confidence"] as number | null | undefined) ?? null };
          }
          const next = applyResolved(body, r, body["original"] ?? undefined);
          if (next["confidence"] === null) delete next["confidence"];
          counts[r.status]++;
          this.sync.serverUpdate({ userId: row.owner_id, device: null }, "annotation", row.id, row.revision, next);
          owners.add(row.owner_id);
        });
        return false;
      });
      if (done) break;
    }
    for (const o of owners) this.sync.notify(o);
    if (owners.size) this.log.info("annotations re-anchored", { bookId, contentVersion: current, ...counts });
    return counts;
  }

  /** Resume any re-anchoring a restart interrupted (RL4): every book with an annotation left behind. */
  reanchorAll(): void {
    const books = this.db
      .prepare(
        `SELECT DISTINCT book_id AS id FROM sync_records
         WHERE type = 'annotation' AND deleted = 0 AND ${ownerCanOpen}
           AND COALESCE(json_extract(body, '$.checkedVersion'), '') <>
             (SELECT current_content_version FROM books WHERE id = book_id)`,
      )
      .all() as { id: string }[];
    for (const b of books) this.reanchorBook(b.id);
  }

  /** The owner's tags, live ones only. */
  tags(ownerId: string): BookNotebook["tags"] {
    return (
      this.db
        .prepare(`SELECT id, body FROM sync_records WHERE owner_id = ? AND type = 'tag' AND deleted = 0 ORDER BY id`)
        .all(ownerId) as { id: string; body: string }[]
    )
      .map((r) => {
        const b = JSON.parse(r.body) as Body;
        return {
          id: r.id,
          name: String(b["name"]),
          ...(typeof b["mergedInto"] === "string" ? { mergedInto: b["mergedInto"] } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The book ids the owner has annotations on, deleted books included (NOTE-40). */
  bookIds(ownerId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT book_id FROM sync_records WHERE owner_id = ? AND type = 'annotation' AND deleted = 0 ORDER BY book_id`,
        )
        .all(ownerId) as { book_id: string }[]
    ).map((r) => r.book_id);
  }

  /**
   * One book's annotations for their owner (NOTE-14): filtered by kind, colour, tag and anchor status,
   * sorted by book order or date, each with its location. Annotations on a book the reader can no longer
   * open are still listed, with their stored quotes and no location (NOTE-40).
   */
  list(ownerId: string, bookId: string, f: ListFilters = {}): BookNotebook {
    const available = canAccess(this.db, ownerId, bookId);
    const bookRow = this.db
      .prepare(`SELECT title, current_content_version AS v FROM books WHERE id = ?`)
      .get(bookId) as { title: string | null; v: string | null } | undefined;
    const tags = this.tags(ownerId);
    const mergedTo = new Map(tags.map((t) => [t.id, t.mergedInto]));
    const finalTag = (id: string): string => {
      let cur = id;
      for (let i = 0; i < 10 && mergedTo.get(cur); i++) cur = mergedTo.get(cur)!;
      return cur;
    };
    const load = (): Row[] =>
      this.db
        .prepare(
          `SELECT owner_id, id, revision, body, meta, created_at, updated_at, book_id FROM sync_records
           WHERE owner_id = ? AND type = 'annotation' AND book_id = ? AND deleted = 0`,
        )
        .all(ownerId, bookId) as unknown as Row[];
    let rows = load();
    // Catch up before listing (NOTE-8): items the job skipped while the reader could not open the book, or
    // a run that failed, are re-anchored as soon as a reader who can open it looks at them.
    if (available && bookRow?.v && rows.some((r) => (JSON.parse(r.body) as Body)["checkedVersion"] !== bookRow.v)) {
      this.reanchorBook(bookId);
      rows = load();
    }
    const counts: BookNotebook["counts"] = {
      total: rows.length,
      needsRepair: 0,
      status: { exact: 0, moved: 0, fuzzy: 0, orphaned: 0 },
    };
    const items: ListedAnnotation[] = [];
    for (const row of rows) {
      const body = JSON.parse(row.body) as Body;
      const status = body["status"] as AnchorStatus;
      counts.status[status]++;
      const repair = needsRepair(body as never);
      if (repair) counts.needsRepair++;
      if (f.kind && body["kind"] !== f.kind) continue;
      if (f.colour && body["colour"] !== f.colour) continue;
      if (f.status && (f.status === "needs-repair" ? !repair : status !== f.status)) continue;
      if (f.tag) {
        const want = finalTag(f.tag);
        if (!((body["tagIds"] as string[] | undefined) ?? []).some((t) => finalTag(t) === want)) continue;
      }
      const history = (JSON.parse(row.meta) as { history?: HistoryEntry[] }).history;
      const anchor = parseAnchor(body["anchor"]);
      let location: ListedAnnotation["location"] = null;
      let point: ListedAnnotation["point"] = null;
      if (available && anchor) {
        try {
          location = this.text.display(bookId, anchor.range.start, anchor.contentVersion);
          if (status !== "orphaned" && anchor.contentVersion === bookRow?.v)
            point = this.text.toPoint(bookId, anchor.range.start, anchor.contentVersion);
        } catch {
          // A pruned version: listed without a location, never hidden.
        }
      }
      items.push({
        id: row.id,
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        body,
        ...(history?.length ? { history } : {}),
        location,
        point,
        needsRepair: repair,
      });
    }
    const byDate = (a: ListedAnnotation, b: ListedAnnotation): number =>
      b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
    if (f.sort === "date") items.sort(byDate);
    else
      items.sort((a, b) => {
        if (a.point && b.point)
          return a.point.seq - b.point.seq || a.point.offset - b.point.offset || a.id.localeCompare(b.id);
        if (a.point || b.point) return a.point ? -1 : 1;
        return byDate(b, a);
      });
    return {
      book: {
        id: bookId,
        title: available ? (bookRow?.title ?? null) : null,
        available,
        contentVersion: available ? (bookRow?.v ?? null) : null,
      },
      items,
      counts,
      tags,
    };
  }
}

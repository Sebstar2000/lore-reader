// SPDX-License-Identifier: AGPL-3.0-only
// The one sync engine (sync-and-offline §4.1, §6): a per-user change feed with an opaque cursor, push with
// client-generated ids, server revisions with compare-and-swap, tombstones, and change hints.
//
// Rules this file enforces: the owner comes from the session, never the body (P1, SYNC-8); every update
// and delete names its base revision (SYNC-4, RL5); creates and replays are idempotent per owner, id and
// mutation id (SYNC-I4); absent is not erase (SYNC-I3); no clock orders writes (SYNC-I2).
import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import {
  applyPatch,
  type Body,
  type Envelope,
  type HistoryEntry,
  type Json,
  type Mutation,
  type MutationResult,
} from "@lore/api";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import { ProblemError, problems } from "../http/problem.ts";
import { checkValue, type RecordType, type Registry } from "./registry.ts";

export const limits = {
  /** Mutations in one push (SYNC-12). */
  mutationsPerPush: 200,
  /** Records in one pull page. */
  pullDefault: 200,
  pullMax: 500,
  /** A pull page ends once its records pass this many characters. */
  pullChars: 4_000_000,
  /** Text history kept per record, newest first to stay: entries, and characters in all of them. */
  historyEntries: 50,
  historyChars: 100_000,
};

/** Envelope fields a client may send in a body; they are ignored (SYNC-8). */
const envelopeFields = new Set(["ownerId", "revision", "updatedAt", "deleted", "id", "type", "changedByDevice"]);

const idPattern = /^[A-Za-z0-9_-]{8,64}$/;

interface Row {
  owner_id: string;
  type: string;
  id: string;
  book_id: string | null;
  scope_key: string | null;
  revision: number;
  deleted: number;
  body: string | null;
  meta: string;
  change_number: number;
  last_mutation_id: string | null;
  changed_by_device: string | null;
  updated_at: string;
}

interface Meta {
  /** The revision that last changed each field. */
  fieldRevs?: Record<string, number>;
  history?: HistoryEntry[];
}

export const syncProblems = {
  ownerMismatch: () =>
    new ProblemError(
      409,
      "sync.owner-mismatch",
      "Signed in as someone else",
      "The signed-in user is not the owner this device expected. Nothing was applied.",
    ),
  cursorExpired: () =>
    new ProblemError(
      410,
      "sync.cursor-expired",
      "Cursor expired",
      "The cursor is older than the tombstone retention period. Pull again from the start.",
    ),
};

export function encodeCursor(n: number): string {
  return Buffer.from(`c1:${n}`).toString("base64url");
}

export function decodeCursor(c: string | undefined | null): number {
  if (!c) return 0;
  const m = /^c1:(\d{1,15})$/.exec(Buffer.from(c, "base64url").toString());
  if (!m) throw problems.validation([{ path: "cursor", code: "invalid" }]);
  return Number(m[1]);
}

/** Who is writing: the owner from the session, and the device name for display only. */
export interface Writer {
  userId: string;
  device: string | null;
}

export interface PullQuery {
  cursor?: string | null;
  types?: string[];
  bookId?: string;
  limit?: number;
}

export interface ServerWrite {
  type: string;
  /** For updates: the record. For creates: a new id, or derived by the caller. */
  id: string;
  bookId: string | null;
  scope?: string;
  body: Body;
}

export class SyncService {
  readonly db: DatabaseSync;
  readonly registry: Registry;
  private readonly clock: Clock;
  private readonly canAccess: (userId: string, bookId: string) => boolean;
  private readonly hints = new EventEmitter();

  constructor(d: {
    db: DatabaseSync;
    clock: Clock;
    registry: Registry;
    canAccess: (userId: string, bookId: string) => boolean;
  }) {
    this.db = d.db;
    this.clock = d.clock;
    this.registry = d.registry;
    this.canAccess = d.canAccess;
    this.hints.setMaxListeners(0);
  }

  // ---- Change numbers and hints (SYNC-2, SYNC-42) ----

  /** The user's latest change number. */
  lastChange(userId: string): number {
    const r = this.db.prepare(`SELECT last_change FROM sync_counters WHERE user_id = ?`).get(userId) as
      { last_change: number } | undefined;
    return r?.last_change ?? 0;
  }

  /** Issue the next change number. Call inside a transaction. */
  nextChange(userId: string): number {
    const r = this.db
      .prepare(
        `INSERT INTO sync_counters (user_id, last_change) VALUES (?, 1)
         ON CONFLICT (user_id) DO UPDATE SET last_change = last_change + 1 RETURNING last_change`,
      )
      .get(userId) as { last_change: number };
    return r.last_change;
  }

  /** Listen for a user's change numbers; returns the unsubscribe function. */
  onChange(userId: string, fn: (changeNumber: number) => void): () => void {
    this.hints.on(userId, fn);
    return () => this.hints.off(userId, fn);
  }

  /** Tell listeners the user's feed moved. Call after the transaction commits. */
  notify(userId: string): void {
    this.hints.emit(userId, this.lastChange(userId));
  }

  // ---- Pull (SYNC-2, SYNC-11) ----

  pull(userId: string, q: PullQuery): { changes: Envelope[]; nextCursor: string; hasMore: boolean } {
    const after = decodeCursor(q.cursor);
    const counter = this.db
      .prepare(`SELECT last_change, purged_through FROM sync_counters WHERE user_id = ?`)
      .get(userId) as { last_change: number; purged_through: number } | undefined;
    // A cursor from before purged tombstones cannot be continued safely (SO1). Zero is a full resync.
    if (after > 0 && counter && after < counter.purged_through) throw syncProblems.cursorExpired();
    if (after > (counter?.last_change ?? 0)) throw problems.validation([{ path: "cursor", code: "invalid" }]);
    const limit = Math.min(Math.max(q.limit ?? limits.pullDefault, 1), limits.pullMax);
    const where = ["owner_id = ?", "change_number > ?"];
    const args: (string | number)[] = [userId, after];
    if (q.types?.length) {
      where.push(`type IN (${q.types.map(() => "?").join(", ")})`);
      args.push(...q.types);
    }
    if (q.bookId) {
      where.push("book_id = ?");
      args.push(q.bookId);
    }
    const page: Row[] = [];
    let hasMore = false;
    let chars = 0;
    for (const r of this.db
      .prepare(`SELECT * FROM sync_records WHERE ${where.join(" AND ")} ORDER BY change_number LIMIT ?`)
      .iterate(...args, limit + 1) as Iterable<unknown> as Iterable<Row>) {
      if (page.length === limit || chars > limits.pullChars) {
        hasMore = true;
        break;
      }
      page.push(r);
      chars += (r.body?.length ?? 0) + r.meta.length;
    }
    const next = hasMore ? page.at(-1)!.change_number : (counter?.last_change ?? after);
    return { changes: page.map((r) => envelope(r)), nextCursor: encodeCursor(next), hasMore };
  }

  // ---- Push (SYNC-3 to SYNC-10, SYNC-12) ----

  push(w: Writer, mutations: unknown[]): MutationResult[] {
    const results = transaction(this.db, () => mutations.map((m) => this.apply(w, m)));
    if (results.some((r) => r.status === "applied")) this.notify(w.userId);
    return results;
  }

  private apply(w: Writer, raw: unknown): MutationResult {
    const m = raw as Partial<Mutation> | null;
    const mutationId = typeof m?.mutationId === "string" ? m.mutationId : "";
    const reject = (reason: string, permanent = true): MutationResult => ({
      mutationId,
      status: "rejected",
      reason,
      permanent,
    });
    if (!m || typeof m !== "object" || !idPattern.test(mutationId)) return reject("invalid-mutation");
    if (typeof m.type !== "string" || typeof m.id !== "string" || !idPattern.test(m.id)) return reject("invalid-id");
    if (m.op !== "create" && m.op !== "update" && m.op !== "delete") return reject("invalid-op");
    const t = this.registry.get(m.type);
    if (!t) return reject("unknown-type");
    if (m.op === "create" ? !t.clientCreate : !t.clientWrite) return reject("server-only-type");
    if (m.set !== undefined && (typeof m.set !== "object" || m.set === null || Array.isArray(m.set)))
      return reject("invalid-set");
    if (m.clear !== undefined && (!Array.isArray(m.clear) || m.clear.some((x) => typeof x !== "string")))
      return reject("invalid-clear");

    const row = this.row(w.userId, t.name, m.id);
    if (m.op === "create") {
      if (row) return { mutationId, status: "applied", record: envelope(row) };
      if (this.db.prepare(`SELECT 1 FROM sync_records WHERE type = ? AND id = ?`).get(t.name, m.id)) {
        // Another owner's id: refused without saying anything about that record (SYNC-3).
        return reject("id-taken");
      }
      let body = cleanBody(t, m.set ?? {});
      const invalid = validate(t, body, "create");
      if (invalid) return reject(invalid);
      const bookId = t.bookField ? ((body[t.bookField] as string | null | undefined) ?? null) : null;
      if (bookId !== null && !this.canAccess(w.userId, bookId)) return reject("no-access");
      // After the access check, so a hook never reads a book for someone who may not open it (P2).
      if (t.prepare) {
        const p = t.prepare({
          ownerId: w.userId,
          op: "create",
          body,
          touched: new Set(Object.keys(body)),
          canAccessBook: true,
        });
        if ("reject" in p) return reject(p.reject);
        body = p.body;
      }
      const scope = t.scope?.(body);
      if (scope !== undefined) {
        const existing = this.db
          .prepare(`SELECT * FROM sync_records WHERE owner_id = ? AND type = ? AND scope_key = ? AND deleted = 0`)
          .get(w.userId, t.name, scope) as Row | undefined;
        // One record per scope: the client adopts the existing one and rebases onto it.
        if (existing) return { mutationId, status: "conflict", record: envelope(existing), reason: "scope-exists" };
      }
      const created = this.insert(w, t, { id: m.id, bookId, scope, body }, mutationId);
      return { mutationId, status: "applied", record: created };
    }

    if (!row) return reject("not-found");
    if (row.last_mutation_id === mutationId) return { mutationId, status: "applied", record: envelope(row) };
    if (!Number.isInteger(m.baseRevision)) return reject("base-revision-required");
    if (row.deleted) {
      if (m.op === "delete") return { mutationId, status: "applied", record: envelope(row) };
      return { mutationId, status: "conflict", record: envelope(row) };
    }
    if (m.baseRevision !== row.revision) return { mutationId, status: "conflict", record: envelope(row) };

    const change = this.nextChange(w.userId);
    const now = this.clock.now().toISOString();
    if (m.op === "delete") {
      this.db
        .prepare(
          `UPDATE sync_records SET revision = revision + 1, deleted = 1, body = NULL, meta = '{}', scope_key = NULL,
             change_number = ?, last_mutation_id = ?, changed_by_device = ?, updated_at = ?, deleted_at = ?
           WHERE owner_id = ? AND type = ? AND id = ?`,
        )
        .run(change, mutationId, w.device, now, now, w.userId, t.name, m.id);
      return { mutationId, status: "applied", record: envelope(this.row(w.userId, t.name, m.id)!) };
    }

    const set = cleanBody(t, m.set ?? {});
    const current = JSON.parse(row.body ?? "{}") as Body;
    for (const k of Object.keys(set)) {
      if (t.fields[k]?.immutable && JSON.stringify(set[k]) !== JSON.stringify(current[k])) {
        return reject("immutable-field");
      }
    }
    for (const k of m.clear ?? []) {
      const f = t.fields[k];
      const clearable = f ? f.clearable === true : !!t.open?.pattern.test(k);
      if (!clearable) return reject("not-clearable");
    }
    let next = applyPatch(current, { set, clear: m.clear ?? [] });
    const invalid = validate(t, next, "update");
    if (invalid) return reject(invalid);
    if (t.prepare) {
      const touched = new Set([...Object.keys(set), ...(m.clear ?? [])]);
      const book = t.bookField ? current[t.bookField] : undefined;
      const p = t.prepare({
        ownerId: w.userId,
        op: "update",
        body: next,
        previous: current,
        touched,
        canAccessBook: typeof book === "string" && this.canAccess(w.userId, book),
      });
      if ("reject" in p) return reject(p.reject);
      next = p.body;
    }
    // A scoped type whose scope moved (a renamed tag): the new scope must be free.
    let scopeKey = row.scope_key;
    if (t.scope) {
      const s = t.scope(next) ?? null;
      if (s !== row.scope_key && s !== null) {
        const taken = this.db
          .prepare(`SELECT 1 FROM sync_records WHERE owner_id = ? AND type = ? AND scope_key = ? AND deleted = 0`)
          .get(w.userId, t.name, s);
        if (taken) return reject("scope-taken");
      }
      scopeKey = s;
    }

    const revision = row.revision + 1;
    const meta = JSON.parse(row.meta) as Meta;
    const fieldRevs = { ...(meta.fieldRevs ?? {}) };
    const history = [...(meta.history ?? [])];
    for (const k of new Set([...Object.keys(set), ...(m.clear ?? []), ...Object.keys(next), ...Object.keys(current)])) {
      const changed = JSON.stringify(current[k]) !== JSON.stringify(next[k]);
      if (!changed) continue;
      // Release 1 keep-both: the later write wins and the text it replaced, if another device wrote it
      // after this client's original base, goes to history (§7.2, NOTE-I6).
      const strategy = t.fields[k]?.merge ?? t.open?.merge;
      if (
        strategy === "keep-both" &&
        m.rebasedFrom !== undefined &&
        (fieldRevs[k] ?? 0) > m.rebasedFrom &&
        current[k] !== undefined
      ) {
        history.push({
          field: k,
          text: current[k]!,
          revision: fieldRevs[k]!,
          ...(row.changed_by_device ? { device: row.changed_by_device } : {}),
          at: now,
        });
      }
      fieldRevs[k] = revision;
    }
    const newMeta: Meta = { fieldRevs, ...(history.length ? { history: recentHistory(history) } : {}) };
    this.db
      .prepare(
        `UPDATE sync_records SET revision = ?, body = ?, meta = ?, scope_key = ?, change_number = ?,
           last_mutation_id = ?, changed_by_device = ?, updated_at = ?
         WHERE owner_id = ? AND type = ? AND id = ?`,
      )
      .run(
        revision,
        JSON.stringify(next),
        JSON.stringify(newMeta),
        scopeKey,
        change,
        mutationId,
        w.device,
        now,
        w.userId,
        t.name,
        m.id,
      );
    return { mutationId, status: "applied", record: envelope(this.row(w.userId, t.name, m.id)!) };
  }

  // ---- Server-side writes (reading state, passes) ----

  row(userId: string, type: string, id: string): Row | undefined {
    return this.db
      .prepare(`SELECT * FROM sync_records WHERE owner_id = ? AND type = ? AND id = ?`)
      .get(userId, type, id) as Row | undefined;
  }

  byScope(userId: string, type: string, scope: string): Envelope | undefined {
    const r = this.db
      .prepare(`SELECT * FROM sync_records WHERE owner_id = ? AND type = ? AND scope_key = ? AND deleted = 0`)
      .get(userId, type, scope) as Row | undefined;
    return r ? envelope(r) : undefined;
  }

  /** Create a record the server owns. Call inside a transaction; notify after commit. */
  serverCreate(w: Writer, write: ServerWrite): Envelope {
    const t = this.registry.get(write.type);
    if (!t) throw new Error(`unknown sync type ${write.type}`);
    return this.insert(w, t, { id: write.id, bookId: write.bookId, scope: write.scope, body: write.body }, null);
  }

  /** Replace a server-owned record's body under CAS. Call inside a transaction; notify after commit. */
  serverUpdate(w: Writer, type: string, id: string, baseRevision: number, body: Body): Envelope {
    const change = this.nextChange(w.userId);
    const res = this.db
      .prepare(
        `UPDATE sync_records SET revision = revision + 1, body = ?, change_number = ?, last_mutation_id = NULL,
           changed_by_device = ?, updated_at = ?
         WHERE owner_id = ? AND type = ? AND id = ? AND revision = ? AND deleted = 0`,
      )
      .run(JSON.stringify(body), change, w.device, this.clock.now().toISOString(), w.userId, type, id, baseRevision);
    if (res.changes !== 1) throw new Error(`server write lost its compare-and-swap on ${type} ${id}`);
    return envelope(this.row(w.userId, type, id)!);
  }

  private insert(
    w: Writer,
    t: RecordType,
    r: { id: string; bookId: string | null; scope: string | undefined; body: Body },
    mutationId: string | null,
  ): Envelope {
    const change = this.nextChange(w.userId);
    const now = this.clock.now().toISOString();
    const fieldRevs = Object.fromEntries(Object.keys(r.body).map((k) => [k, 1]));
    this.db
      .prepare(
        `INSERT INTO sync_records (owner_id, type, id, book_id, scope_key, revision, deleted, body, meta,
           change_number, last_mutation_id, changed_by_device, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        w.userId,
        t.name,
        r.id,
        r.bookId,
        r.scope ?? null,
        JSON.stringify(r.body),
        JSON.stringify({ fieldRevs }),
        change,
        mutationId,
        w.device,
        now,
        now,
      );
    return envelope(this.row(w.userId, t.name, r.id)!);
  }

  // ---- Retention (SO1) ----

  /** Remove tombstones older than the retention period; older cursors then get cursor-expired. */
  purgeTombstones(retentionDays: number): number {
    const before = new Date(this.clock.now().getTime() - retentionDays * 86_400_000).toISOString();
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(
          `SELECT owner_id, MAX(change_number) AS n FROM sync_records WHERE deleted = 1 AND deleted_at < ? GROUP BY owner_id`,
        )
        .all(before) as { owner_id: string; n: number }[];
      for (const r of rows) {
        this.db
          .prepare(`UPDATE sync_counters SET purged_through = MAX(purged_through, ?) WHERE user_id = ?`)
          .run(r.n, r.owner_id);
      }
      return Number(
        this.db.prepare(`DELETE FROM sync_records WHERE deleted = 1 AND deleted_at < ?`).run(before).changes,
      );
    });
  }
}

export function envelope(r: Row): Envelope {
  const meta = JSON.parse(r.meta) as Meta;
  return {
    type: r.type,
    id: r.id,
    ownerId: r.owner_id,
    revision: r.revision,
    deleted: r.deleted === 1,
    updatedAt: r.updated_at,
    ...(r.changed_by_device ? { changedByDevice: r.changed_by_device } : {}),
    ...(r.body !== null ? { body: JSON.parse(r.body) as Body } : {}),
    ...(meta.history?.length && !r.deleted ? { history: meta.history } : {}),
  };
}

/** The newest history that fits the limits; the newest entry always stays. */
function recentHistory(all: HistoryEntry[]): HistoryEntry[] {
  let from = all.length;
  let chars = 0;
  while (from > 0 && all.length - from < limits.historyEntries) {
    chars += JSON.stringify(all[from - 1]!.text).length;
    if (chars > limits.historyChars && from < all.length) break;
    from--;
  }
  return all.slice(from);
}

/** Drop envelope and server-only fields from a pushed body (SYNC-8). */
function cleanBody(t: RecordType, set: Record<string, unknown>): Body {
  const out: Body = {};
  for (const [k, v] of Object.entries(set)) {
    if (envelopeFields.has(k) || k === "__proto__") continue;
    if (t.fields[k]?.merge === "server-only") continue;
    out[k] = v as Json;
  }
  return out;
}

/** The reason a body is invalid for its type, or undefined (SYNC-6, SYNC-12). */
function validate(t: RecordType, body: Body, op: "create" | "update"): string | undefined {
  if (Buffer.byteLength(JSON.stringify(body)) > t.maxBodyBytes) return "too-large";
  let open = 0;
  for (const [k, v] of Object.entries(body)) {
    const f = t.fields[k];
    if (f) {
      const bad = checkValue(f, v);
      if (bad) return `${bad}:${k}`;
    } else if (t.open && t.open.pattern.test(k)) {
      if (v === null) return `null-not-allowed:${k}`;
      if (Buffer.byteLength(JSON.stringify(v)) > t.open.maxBytes) return `too-large:${k}`;
      open++;
    } else {
      return `unknown-field:${k}`;
    }
  }
  if (t.open && open > t.open.maxFields) return "too-many-fields";
  if (op === "create") {
    for (const [k, f] of Object.entries(t.fields)) {
      if (f.required && !Object.hasOwn(body, k)) return `required:${k}`;
    }
    const bad = t.check?.(body);
    if (bad) return bad;
  }
  return undefined;
}

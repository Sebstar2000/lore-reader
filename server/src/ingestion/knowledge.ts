// SPDX-License-Identifier: AGPL-3.0-only
// Stored book knowledge and the `KnowledgeSource` the bounded data layer reads (data model §5,
// ING-41, ING-42, ING-44). Rows belong to extraction runs and carry locators; points are derived here
// per content version, and an item whose stamp or citation does not resolve is not served (BND-15).
//
// What is served for a book and content version:
// - per facet, the active run; on a book's first run, the run being built, up to its `readyThrough`
//   (ING-42);
// - from a run of another content version, only knowledge whose blocks all exist unchanged there with the
//   same counting status (a block id derives from its text, so an existing id is unchanged text). Facts
//   must also still pass the hindsight lint against the new version's term index (an edit may move a
//   term's first occurrence later), and their entities must be carried too. Snapshots summarise all the
//   text before them, so they carry only while the counting text before their `asOf` is identical
//   (ING-44; progressive passes re-run from the first changed section).
//
// Reads here are unbounded: only the bounded layer (as its knowledge source) and ingestion use them. The
// static check keeps reader-facing modules off these tables (BND-20).
import type { DatabaseSync } from "node:sqlite";
import { comparePoints, type Locator, type Point, type TextRange } from "@lore/api";
import type {
  AliasItem,
  Citation,
  EntityItem,
  FactItem,
  KnowledgeSource,
  SnapshotItem,
} from "../boundary/knowledge.ts";
import type { TermEntry } from "../boundary/terms.ts";
import type { TextView } from "../boundary/view.ts";
import { Lint } from "./steps.ts";
import { payloadStrings } from "./text.ts";

export interface RunRow {
  id: string;
  book_id: string;
  facet: string;
  content_version: string;
  facet_version: string;
  extraction_version: number;
  bindings: string;
  state: "building" | "complete" | "failed" | "cancelled" | "superseded";
  active: number;
  ready_through_seq: number | null;
  job_id: string | null;
  started_at: string;
  completed_at: string | null;
}

interface Items {
  entities: EntityItem[];
  aliases: AliasItem[];
  facts: FactItem[];
  snapshots: SnapshotItem[];
}

const empty = (): Items => ({ entities: [], aliases: [], facts: [], snapshots: [] });

const idMaps = new WeakMap<TextView, Map<string, number>>();
function seqOf(v: TextView, blockId: string): number | undefined {
  let m = idMaps.get(v);
  if (!m) idMaps.set(v, (m = new Map(v.blocks.map((b) => [b.id, b.seq]))));
  return m.get(blockId);
}

export class KnowledgeStore {
  private readonly db: DatabaseSync;
  private readonly view: (bookId: string, version: string) => TextView | null;
  private readonly terms: (view: TextView) => readonly TermEntry[];
  private readonly exemptions: (bookId: string) => ReadonlySet<string>;
  private readonly cache = new Map<string, Items>();
  /** Told when a book's served knowledge may have changed. */
  onChange: (bookId: string) => void = () => {};

  constructor(d: {
    db: DatabaseSync;
    view: (bookId: string, version: string) => TextView | null;
    terms: (view: TextView) => readonly TermEntry[];
    exemptions: (bookId: string) => ReadonlySet<string>;
  }) {
    this.db = d.db;
    this.view = d.view;
    this.terms = d.terms;
    this.exemptions = d.exemptions;
  }

  invalidate(bookId: string): void {
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${bookId}\u0000`)) this.cache.delete(k);
    this.onChange(bookId);
  }

  run(id: string): RunRow | undefined {
    return this.db.prepare(`SELECT * FROM extraction_runs WHERE id = ?`).get(id) as RunRow | undefined;
  }

  activeRun(bookId: string, facet: string): RunRow | undefined {
    return this.db
      .prepare(`SELECT * FROM extraction_runs WHERE book_id = ? AND facet = ? AND active = 1`)
      .get(bookId, facet) as RunRow | undefined;
  }

  /** The runs that serve a book: active ones, and a first run still being built (ING-42). */
  servingRuns(bookId: string): RunRow[] {
    return this.db
      .prepare(
        `SELECT * FROM extraction_runs r WHERE book_id = ? AND (active = 1 OR (state = 'building' AND NOT EXISTS (
           SELECT 1 FROM extraction_runs a WHERE a.book_id = r.book_id AND a.facet = r.facet AND a.active = 1)))
         ORDER BY facet`,
      )
      .all(bookId) as unknown as RunRow[];
  }

  // ---- Reading rows -------------------------------------------------------------------------------

  private rows(runId: string): {
    entities: Record<string, unknown>[];
    aliases: Record<string, unknown>[];
    facts: Record<string, unknown>[];
    snapshots: Record<string, unknown>[];
  } {
    return {
      entities: this.db.prepare(`SELECT * FROM entities WHERE run_id = ? ORDER BY id`).all(runId) as Record<
        string,
        unknown
      >[],
      aliases: this.db.prepare(`SELECT * FROM aliases WHERE run_id = ? ORDER BY entity_id, text`).all(runId) as Record<
        string,
        unknown
      >[],
      facts: this.db.prepare(`SELECT * FROM facts WHERE run_id = ? ORDER BY id`).all(runId) as Record<
        string,
        unknown
      >[],
      snapshots: this.db.prepare(`SELECT * FROM snapshots WHERE run_id = ? ORDER BY id`).all(runId) as Record<
        string,
        unknown
      >[],
    };
  }

  /**
   * A run's items resolved in `target` (a view of some content version). `carry` holds the run's own
   * version view when the target differs; `limit` cuts items stamped after a point (readyThrough).
   */
  private resolve(run: RunRow, target: TextView, carry: TextView | null, limit: Point | null): Items {
    const out = empty();
    const r = this.rows(run.id);
    const pt = (b: unknown, o: unknown): Point | null => {
      const loc = { blockId: String(b), offset: Number(o) };
      return this.point(target, carry, loc);
    };
    const range = (c: TextRange): Citation | null => {
      const s = this.point(target, carry, c.start);
      const e = this.point(target, carry, c.end);
      return s && e ? { start: s, end: e } : null;
    };
    const ranges = (json: unknown): Citation[] | null => {
      const out2: Citation[] = [];
      for (const c of JSON.parse(String(json)) as TextRange[]) {
        const x = range(c);
        if (!x) return null;
        out2.push(x);
      }
      return out2;
    };
    const within = (p: Point): boolean => !limit || comparePoints(p, limit) <= 0;
    const units = (json: unknown): Record<string, Point> | undefined => {
      const m = JSON.parse(String(json)) as Record<string, Locator>;
      const o: Record<string, Point> = {};
      for (const [u, l] of Object.entries(m)) {
        const p = this.point(target, carry, l);
        if (p) o[u] = p;
      }
      return Object.keys(o).length ? o : undefined;
    };
    for (const e of r.entities) {
      const first = pt(e["first_block"], e["first_offset"]);
      const citations = ranges(e["citations"]);
      if (!first || !citations || !within(first)) continue;
      const present = e["present_block"] ? pt(e["present_block"], e["present_offset"]) : null;
      const uf = units(e["unit_first"]);
      out.entities.push({
        id: String(e["id"]),
        kind: String(e["kind"]),
        name: String(e["name"]),
        firstSeen: first,
        ...(present && within(present) ? { firstPresent: present } : {}),
        ...(uf ? { unitFirstSeen: uf } : {}),
        citations,
      });
    }
    const served = new Set(out.entities.map((e) => e.id));
    for (const a of r.aliases) {
      const at = pt(a["learned_block"], a["learned_offset"]);
      const citations = ranges(a["citations"]);
      if (!at || !citations || !within(at) || !served.has(String(a["entity_id"]))) continue;
      const ul = units(a["unit_learned"]);
      out.aliases.push({
        entityId: String(a["entity_id"]),
        text: String(a["text"]),
        learnedAt: at,
        ...(ul ? { unitLearnedAt: ul } : {}),
        citations,
      });
    }
    const lint = carry ? new Lint(this.terms(target), this.exemptions(run.book_id)) : null;
    for (const f of r.facts) {
      const at = pt(f["learned_block"], f["learned_offset"]);
      const citations = ranges(f["citations"]);
      if (!at || !citations || !within(at)) continue;
      const entities = JSON.parse(String(f["entities"])) as string[];
      if (!entities.every((x) => served.has(x))) continue;
      const payload = JSON.parse(String(f["payload"])) as unknown;
      if (lint && lint.hits(payloadStrings(payload), at).length) continue;
      out.facts.push({
        id: String(f["id"]),
        facet: String(f["facet"]),
        type: String(f["type"]),
        entities,
        learnedAt: at,
        citations,
        ...(f["all_citations"] === 1 ? { allCitationsRequired: true } : {}),
        scope: f["scope"] as FactItem["scope"],
        provenance: f["provenance"] as FactItem["provenance"],
        payload,
      });
    }
    const unchangedThrough = carry ? this.identicalPrefix(carry, target) : null;
    for (const s of r.snapshots) {
      const at = pt(s["as_of_block"], s["as_of_offset"]);
      const citations = ranges(s["citations"]);
      if (!at || !citations || !within(at)) continue;
      if (carry) {
        const own = seqOf(carry, String(s["as_of_block"]));
        if (own === undefined || unchangedThrough === null || own > unchangedThrough) continue;
      }
      if (lint && lint.hits([String(s["text"])], at).length) continue;
      out.snapshots.push({
        id: String(s["id"]),
        kind: String(s["kind"]),
        subjectId: String(s["subject_id"]),
        asOf: at,
        scopeKind: s["scope_kind"] as SnapshotItem["scopeKind"],
        ...(s["unit_id"] ? { unitId: String(s["unit_id"]) } : {}),
        text: String(s["text"]),
        citations,
      });
    }
    return out;
  }

  /**
   * A locator as a point in `target`. Carried from another version only when the block exists there
   * (its text is unchanged) and counts the same in both. A locator in apparatus rounds down (B6).
   */
  private point(target: TextView, carry: TextView | null, loc: Locator): Point | null {
    const seq = seqOf(target, loc.blockId);
    if (seq === undefined) return null;
    const b = target.blocks[seq]!;
    if (!Number.isInteger(loc.offset) || loc.offset < 0 || loc.offset > b.text.length) return null;
    if (carry) {
      const own = seqOf(carry, loc.blockId);
      if (own === undefined || carry.counts(own) !== target.counts(seq)) return null;
    }
    const p = { seq, offset: loc.offset };
    return target.counts(seq) ? p : target.roundDown(p);
  }

  /** The last seq in `from` up to which its counting blocks match `to`'s exactly, in order; -1 if none. */
  identicalPrefix(from: TextView, to: TextView): number {
    const a = from.blocks.filter((b) => from.counts(b.seq));
    const b = to.blocks.filter((x) => to.counts(x.seq));
    let last = -1;
    for (let i = 0; i < a.length && i < b.length; i++) {
      // Same blocks and the same unit membership (a unit id names its membership): a moved unit boundary
      // ends the prefix, so per-unit data from the old version is not served for the new one.
      if (a[i]!.id !== b[i]!.id || a[i]!.unitId !== b[i]!.unitId) break;
      last = a[i]!.seq;
    }
    return a.length === 0 ? -1 : last;
  }

  /** What the bounded layer serves for a book and version (see the file comment). */
  served(bookId: string, version: string): Items {
    const key = `${bookId}\u0000${version}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const target = this.view(bookId, version);
    const out = empty();
    if (target) {
      for (const run of this.servingRuns(bookId)) {
        const carry = run.content_version === version ? null : this.view(bookId, run.content_version);
        if (run.content_version !== version && !carry) continue;
        const limit =
          run.state === "building"
            ? run.ready_through_seq === null
              ? { seq: -2, offset: 0 }
              : { seq: run.ready_through_seq, offset: Number.MAX_SAFE_INTEGER }
            : null;
        const items = this.resolve(run, target, carry, limit);
        out.entities.push(...items.entities);
        out.aliases.push(...items.aliases);
        out.facts.push(...items.facts);
        out.snapshots.push(...items.snapshots);
      }
    }
    if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, out);
    return out;
  }

  /** The layer's knowledge source (B3: the bounded layer is the only reader-facing path to it). */
  source(): KnowledgeSource {
    return {
      entities: (b, v) => this.served(b, v).entities,
      aliases: (b, v) => this.served(b, v).aliases,
      facts: (b, v) => this.served(b, v).facts,
      snapshots: (b, v) => this.served(b, v).snapshots,
    };
  }

  /**
   * One run's own items in its own version, with facts of other facets that this one depends on (served
   * knowledge): what step inputs are assembled from, always through a bounded read at the horizon (ING-24).
   */
  runSource(run: RunRow, dependsOn: readonly string[]): KnowledgeSource {
    let items: Items | undefined;
    const load = (): Items => {
      if (items) return items;
      const v = this.view(run.book_id, run.content_version);
      items = v ? this.resolve(run, v, null, null) : empty();
      if (dependsOn.length) {
        const deps = this.served(run.book_id, run.content_version);
        items.facts.push(...deps.facts.filter((f) => dependsOn.includes(f.facet)));
      }
      return items;
    };
    return {
      entities: () => load().entities,
      aliases: () => load().aliases,
      facts: () => load().facts,
      snapshots: () => load().snapshots,
    };
  }

  /** A book was deleted: its runs and knowledge go (rows cascade from the runs). */
  bookDeleted(bookId: string): void {
    this.db.prepare(`DELETE FROM extraction_runs WHERE book_id = ?`).run(bookId);
    this.db.prepare(`DELETE FROM ingestion_events WHERE book_id = ?`).run(bookId);
    this.invalidate(bookId);
  }
}

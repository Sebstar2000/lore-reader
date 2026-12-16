// SPDX-License-Identifier: AGPL-3.0-only
// The unbounded access module (BND-20): stored term indexes, term contributions, exemptions and reveal
// pairs, read and written without a boundary. Ingestion, admin tools and the boundary module itself may
// use it; the static check (static.test.ts) fails the build if a reader-facing module imports it.
import type { DatabaseSync } from "node:sqlite";
import type { Point } from "@lore/api";
import { accessibleBookSql } from "../access/books.ts";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import type { RevealPair } from "./layer.ts";
import { wordReference } from "./reference.ts";
import { buildTermIndex, normaliseTerm, termIndexVersion, type TermContribution, type TermEntry } from "./terms.ts";
import type { TextView } from "./view.ts";

interface TermRow {
  term_id: string;
  term: string;
  normalised: string;
  kind: TermEntry["kind"];
  source: string;
  entity_id: string | null;
  first_seq: number | null;
  first_offset: number | null;
  out_seq: number | null;
  out_offset: number | null;
  units: string;
  frequency: number;
  common: number;
}

const point = (seq: number | null, offset: number | null): Point | null =>
  seq === null || offset === null ? null : { seq, offset };

export class TermStore {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly cache = new Map<string, readonly TermEntry[]>();
  /** Called after any change to a book's terms or exemptions (the layer drops cached future sets). */
  onChange: (bookId: string) => void = () => {};

  constructor(d: { db: DatabaseSync; clock: Clock }) {
    this.db = d.db;
    this.clock = d.clock;
  }

  private built(bookId: string, version: string): boolean {
    const r = this.db
      .prepare(`SELECT builder_version AS v FROM term_index_builds WHERE book_id = ? AND content_version = ?`)
      .get(bookId, version) as { v: number } | undefined;
    return r?.v === termIndexVersion;
  }

  /** Builds and stores the index for a version (deterministic, no AI; ING-35's readable-tier part). */
  build(view: TextView): readonly TermEntry[] {
    const contributions = (
      this.db
        .prepare(
          `SELECT term, kind, source, entity_id FROM term_contributions WHERE book_id = ? AND content_version = ?`,
        )
        .all(view.bookId, view.contentVersion) as {
        term: string;
        kind: TermEntry["kind"];
        source: string;
        entity_id: string | null;
      }[]
    ).map((r): TermContribution => ({ term: r.term, kind: r.kind, source: r.source, entityId: r.entity_id }));
    const lang = this.db.prepare(`SELECT language FROM books WHERE id = ?`).get(view.bookId) as
      { language: string | null } | undefined;
    const entries = buildTermIndex(view, contributions, wordReference(lang?.language ?? null));
    transaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM term_index_builds WHERE book_id = ? AND content_version = ?`)
        .run(view.bookId, view.contentVersion);
      this.db
        .prepare(
          `INSERT INTO term_index_builds (book_id, content_version, builder_version, built_at, terms) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(view.bookId, view.contentVersion, termIndexVersion, this.clock.now().toISOString(), entries.length);
      const ins = this.db.prepare(
        `INSERT INTO term_index (book_id, content_version, term_id, term, normalised, kind, source, entity_id,
           first_seq, first_offset, out_seq, out_offset, units, frequency, common)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const e of entries)
        ins.run(
          view.bookId,
          view.contentVersion,
          e.id,
          e.term,
          e.normalised,
          e.kind,
          e.source,
          e.entityId,
          e.first?.seq ?? null,
          e.first?.offset ?? null,
          e.firstOutside?.seq ?? null,
          e.firstOutside?.offset ?? null,
          JSON.stringify(e.units),
          e.frequency,
          e.common ? 1 : 0,
        );
    });
    this.cache.set(`${view.bookId}\u0000${view.contentVersion}`, entries);
    this.onChange(view.bookId);
    return entries;
  }

  /**
   * The index for a version, built on first use if missing or stale, so screening never runs on an
   * empty set by accident (B12: fail closed).
   */
  terms(view: TextView): readonly TermEntry[] {
    const key = `${view.bookId}\u0000${view.contentVersion}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (!this.built(view.bookId, view.contentVersion)) return this.build(view);
    const rows = this.db
      .prepare(`SELECT * FROM term_index WHERE book_id = ? AND content_version = ? ORDER BY normalised`)
      .all(view.bookId, view.contentVersion) as unknown as TermRow[];
    const entries = rows.map((r): TermEntry => ({
      id: r.term_id,
      term: r.term,
      normalised: r.normalised,
      kind: r.kind,
      source: r.source,
      entityId: r.entity_id,
      first: point(r.first_seq, r.first_offset),
      firstOutside: point(r.out_seq, r.out_offset),
      units: JSON.parse(r.units) as string[],
      frequency: r.frequency,
      common: r.common === 1,
    }));
    if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, entries);
    return entries;
  }

  /** Terms ingestion contributes for a version (M15: registry names, aliases, facet terms); rebuilds. */
  contribute(view: TextView, terms: readonly TermContribution[]): void {
    const ins = this.db.prepare(
      `INSERT OR REPLACE INTO term_contributions (book_id, content_version, term, kind, source, entity_id) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    transaction(this.db, () => {
      for (const t of terms) ins.run(view.bookId, view.contentVersion, t.term, t.kind, t.source, t.entityId ?? null);
    });
    this.build(view);
  }

  exemptions(bookId: string): ReadonlySet<string> {
    return new Set(
      (
        this.db.prepare(`SELECT normalised FROM term_exemptions WHERE book_id = ?`).all(bookId) as {
          normalised: string;
        }[]
      ).map((r) => r.normalised),
    );
  }

  /** Every book with exemptions that the user can open, for the admin list. */
  allExemptions(userId: string): { bookId: string; terms: string[] }[] {
    const rows = this.db
      .prepare(
        `SELECT e.book_id, e.normalised FROM term_exemptions e JOIN books b ON b.id = e.book_id
         WHERE b.status = 'ready' AND ${accessibleBookSql("b")} ORDER BY e.book_id, e.normalised`,
      )
      .all(userId, userId) as { book_id: string; normalised: string }[];
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.book_id, [...(out.get(r.book_id) ?? []), r.normalised]);
    return [...out].map(([bookId, terms]) => ({ bookId, terms }));
  }

  /** Replaces a book's exemption list (BND-26). Returns the normalised forms stored. */
  setExemptions(bookId: string, terms: readonly string[], by: string | null): string[] {
    const forms = [...new Set(terms.map(normaliseTerm).filter(Boolean))].sort();
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM term_exemptions WHERE book_id = ?`).run(bookId);
      const ins = this.db.prepare(
        `INSERT INTO term_exemptions (book_id, normalised, added_by, added_at) VALUES (?, ?, ?, ?)`,
      );
      for (const f of forms) ins.run(bookId, f, by, this.clock.now().toISOString());
    });
    this.onChange(bookId);
    return forms;
  }

  reveals(bookId: string, version: string): RevealPair[] {
    return (
      this.db
        .prepare(`SELECT * FROM reveal_pairs WHERE book_id = ? AND content_version = ? ORDER BY id`)
        .all(bookId, version) as {
        id: string;
        facet: string;
        member_a: string;
        member_b: string;
        links: string;
        role_words: string;
        established_seq: number;
        established_offset: number;
      }[]
    ).map((r) => ({
      id: r.id,
      facet: r.facet,
      a: JSON.parse(r.member_a) as RevealPair["a"],
      b: JSON.parse(r.member_b) as RevealPair["b"],
      links: JSON.parse(r.links) as string[],
      roleWords: JSON.parse(r.role_words) as string[],
      established: { seq: r.established_seq, offset: r.established_offset },
    }));
  }

  /** Facets record reveal pairs for a version (M16 onwards); replaces the facet's pairs. */
  recordReveals(bookId: string, version: string, facet: string, pairs: readonly Omit<RevealPair, "facet">[]): void {
    transaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM reveal_pairs WHERE book_id = ? AND content_version = ? AND facet = ?`)
        .run(bookId, version, facet);
      const ins = this.db.prepare(
        `INSERT INTO reveal_pairs (book_id, content_version, id, facet, member_a, member_b, links, role_words, established_seq, established_offset)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of pairs)
        ins.run(
          bookId,
          version,
          p.id,
          facet,
          JSON.stringify(p.a),
          JSON.stringify(p.b),
          JSON.stringify(p.links),
          JSON.stringify(p.roleWords),
          p.established.seq,
          p.established.offset,
        );
    });
    this.onChange(bookId);
  }

  /** A deleted book loses its derived boundary data (its exemptions go with the row's cascade or here). */
  bookDeleted(bookId: string): void {
    transaction(this.db, () => {
      for (const t of ["term_index", "term_index_builds", "term_contributions", "reveal_pairs", "term_exemptions"])
        this.db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
    });
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${bookId}\u0000`)) this.cache.delete(k);
    this.onChange(bookId);
  }
}

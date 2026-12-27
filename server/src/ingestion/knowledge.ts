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
import type { PersonClass } from "../policy/classification.ts";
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
import type { RevealPair } from "../boundary/layer.ts";
import { knowledgeUpdateType, type FacetRegistry, type KnownByEntry } from "./registry.ts";
import { Lint } from "./steps.ts";
import { payloadStrings } from "./text.ts";
import { createHash } from "node:crypto";

/** Lower-case words of a name, without articles: "the Grey Factor" and "Grey Factor" share all of them. */
const nameWords = (n: string): string[] =>
  n
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && w !== "the" && w !== "a" && w !== "an");
const hashText = (t: string): string => createHash("sha256").update(t).digest("hex").slice(0, 12);

/** Words before a name that are also roles a text may reveal: alone, they are never someone's name. */
const titles = new Set(
  (
    "mr mrs ms miss dr doctor sir madam lord lady king queen prince princess duke duchess count countess baron " +
    "baroness emperor empress captain colonel major general sergeant lieutenant inspector constable judge " +
    "professor reverend father mother brother sister uncle aunt son daughter husband wife master mistress saint"
  ).split(" "),
);
const possessive = /['’]s?(?=\s|$)/gu;

/**
 * Sorts the words a model gave for a reveal (BND-29a). A name the reader already has is not a role word: with
 * "Hyde" as one, every sentence that names Hyde would be withheld. A member's own name is dropped, and another
 * entity's name makes that entity the other side of the reveal, so "Hyde is Jekyll" is still caught. A name
 * first given in the block that reveals (`at`) stays a word, because the pair holds until that block ends.
 */
export function sortRevealWords(
  given: readonly string[],
  members: readonly string[],
  all: { entities: readonly EntityItem[]; aliases: readonly AliasItem[] },
  at: Point,
): { words: string[]; others: string[] } {
  const known = new Map<string, { words: Set<string>; last: Set<string> }>();
  const add = (id: string, name: string, from: Point): void => {
    const own = nameWords(name);
    // One word after an article ("the Murderer") is a description, which may be the very role revealed.
    if (own.length === 0 || from.seq >= at.seq || (own.length === 1 && /^(?:the|an?)\s/i.test(name.trim()))) return;
    const k = known.get(id) ?? { words: new Set<string>(), last: new Set<string>() };
    for (const w of own) k.words.add(w);
    k.last.add(own.at(-1)!);
    known.set(id, k);
  };
  for (const e of all.entities) add(e.id, e.name, e.firstSeen);
  for (const a of all.aliases) add(a.entityId, a.text, a.learnedAt);
  const words: string[] = [];
  const others = new Set<string>();
  for (const w of given) {
    // Only a capitalised word is a name: "the murderer" stays a role, whoever has been called that.
    const parts = /^\p{Lu}/u.test(w.trim()) ? nameWords(w.replace(possessive, "")) : [];
    const inSet = (set: Set<string>, x: string): boolean => set.has(x) || set.has(x.replace(/s$/, ""));
    const names = (id: string): boolean => {
      const k = known.get(id);
      return !!k && parts.some((x) => !titles.has(x)) && parts.every((x) => inSet(k.words, x));
    };
    if (members.some(names)) continue;
    const other = [...known.keys()].filter((id) => names(id) && inSet(known.get(id)!.last, parts.at(-1)!));
    if (other.length) for (const id of other) others.add(id);
    else words.push(w);
  }
  return { words, others: [...others] };
}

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

export interface EntityClassification {
  realPerson: NonNullable<EntityItem["realPerson"]>;
  policyRole: EntityItem["policyRole"] | null;
  also?: PersonClass[];
}

interface Items {
  entities: EntityItem[];
  aliases: AliasItem[];
  facts: FactItem[];
  snapshots: SnapshotItem[];
  reveals: RevealPair[];
}

const empty = (): Items => ({ entities: [], aliases: [], facts: [], snapshots: [], reveals: [] });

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
  private readonly facets: FacetRegistry | null;
  private readonly classifications: (bookId: string) => ReadonlyMap<string, EntityClassification>;
  /** Told when a book's served knowledge may have changed. */
  onChange: (bookId: string) => void = () => {};

  constructor(d: {
    db: DatabaseSync;
    view: (bookId: string, version: string) => TextView | null;
    terms: (view: TextView) => readonly TermEntry[];
    exemptions: (bookId: string) => ReadonlySet<string>;
    /** Facet declarations: presence, same-as facts and reveal pairs (M16). */
    facets?: FacetRegistry;
    /** The admin's real-person classifications of a book's entities, by entity id (SRV-44). */
    classifications?: (bookId: string) => ReadonlyMap<string, EntityClassification>;
  }) {
    this.classifications = d.classifications ?? (() => new Map());
    this.facets = d.facets ?? null;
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
    sameAs: Record<string, unknown>[];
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
      sameAs: this.db
        .prepare(`SELECT * FROM same_as_links WHERE run_id = ? ORDER BY entity_a, entity_b`)
        .all(runId) as Record<string, unknown>[],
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
    const classified = this.classifications(run.book_id);
    const kinds = new Map((this.facets?.get(run.facet)?.entityKinds ?? []).map((k) => [k.kind, k.realPerson]));
    for (const e of r.entities) {
      const first = pt(e["first_block"], e["first_offset"]);
      const citations = ranges(e["citations"]);
      if (!first || !citations || !within(first)) continue;
      const present = e["present_block"] ? pt(e["present_block"], e["present_offset"]) : null;
      const uf = units(e["unit_first"]);
      const own = classified.get(String(e["id"]));
      const realPerson = own?.realPerson ?? kinds.get(String(e["kind"]));
      out.entities.push({
        ...(realPerson ? { realPerson } : {}),
        ...(own?.policyRole ? { policyRole: own.policyRole } : {}),
        ...(own?.also ? { also: own.also } : {}),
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
      // Who knows the fact (data model §5): entries whose stamp or citation does not resolve here are
      // dropped, never served at another point; an entry is never earlier than the fact.
      let knownBy: FactItem["knownBy"];
      if (f["known_by"]) {
        knownBy = [];
        for (const k of JSON.parse(String(f["known_by"])) as KnownByEntry[]) {
          const kp = this.point(target, carry, k.learnedAt);
          const kc = k.citation ? range(k.citation) : null;
          if (!kp || (k.citation && !kc) || !served.has(k.entityId)) continue;
          knownBy.push({
            entityId: k.entityId,
            learnedAt: comparePoints(kp, at) < 0 ? at : kp,
            ...(k.mode ? { mode: k.mode } : {}),
            ...(kc ? { citation: kc } : {}),
          });
        }
      }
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
        ...(knownBy ? { knownBy } : {}),
        ...(f["common"] === 1 ? { common: true } : {}),
      });
    }
    this.derived(run, r.sameAs, out, pt, ranges, within, target);
    out.reveals = this.pairs(run, out, r.sameAs, target, pt);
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
   * What a facet declares on top of its rows (M16), derived here from the items this version serves, so
   * carry-forward, re-import and delete need nothing more:
   * - presence: with `presence` declared, an entity's `firstPresent` (and, per unit, `unitFirstPresent`)
   *   comes only from those verified facts, never from the registry's cheaper mark (FIC-2);
   * - knowledge updates (`<facet>.knowledge-update` facts) fold into the fact they name by id: a later
   *   `knownBy` entry, or the point where it became common knowledge (`commonAt`); they are not served;
   * - `knownBy`: one entry per entity and mode, the earliest (data model §5);
   * - same-as links as identity-reveal facts, with names filled in at the boundary (FIC-D1);
   * - reveal pairs (BND-29a, FIC-6) from same-as links, late aliases and facts the facet says reveal
   *   something late, each established at the end of the block that reveals it.
   * Pairs are derived from all of a run's rows (`pairRows`), even past a first run's `readyThrough`.
   */
  private derived(
    run: RunRow,
    sameAs: Record<string, unknown>[],
    out: Items,
    pt: (b: unknown, o: unknown) => Point | null,
    ranges: (json: unknown) => Citation[] | null,
    within: (p: Point) => boolean,
    target: TextView,
  ): void {
    const m = this.facets?.get(run.facet);
    if (!m) return;
    const byId = new Map(out.entities.map((e) => [e.id, e]));
    const blockEnd = (p: Point): Point => ({ seq: p.seq, offset: target.blocks[p.seq]?.text.length ?? p.offset });
    const later = (a: Point, b: Point): Point => (comparePoints(a, b) < 0 ? b : a);
    if (m.presence) {
      const { type, field } = m.presence;
      for (const e of out.entities) {
        delete e.firstPresent;
        delete e.unitFirstPresent;
      }
      for (const f of out.facts) {
        if (f.type !== type) continue;
        const id = (f.payload as Record<string, unknown> | null)?.[field];
        const e = typeof id === "string" ? byId.get(id) : undefined;
        if (!e) continue;
        const p = f.learnedAt;
        if (!e.firstPresent || comparePoints(p, e.firstPresent) < 0) e.firstPresent = p;
        const u = target.units.find((x) => x.startSeq <= p.seq && p.seq <= x.endSeq);
        if (u) {
          const per = (e.unitFirstPresent ??= {});
          if (!per[u.id] || comparePoints(p, per[u.id]!) < 0) per[u.id] = p;
        }
      }
    }
    // Knowledge updates: folded into their fact, never served themselves.
    const updateType = knowledgeUpdateType(m.id);
    const facts = new Map(out.facts.map((f) => [f.id, f]));
    for (const u of out.facts) {
      if (u.type !== updateType) continue;
      const pl = (u.payload ?? {}) as { factId?: unknown; entityIds?: unknown; mode?: unknown; public?: unknown };
      const f = typeof pl.factId === "string" ? facts.get(pl.factId) : undefined;
      if (!f || f.type === updateType) continue;
      const at = later(u.learnedAt, f.learnedAt);
      if (pl.public === true) {
        if (comparePoints(at, f.learnedAt) <= 0) f.common = true;
        else if (!f.common && (!f.commonAt || comparePoints(at, f.commonAt) < 0)) f.commonAt = at;
      }
      for (const id of Array.isArray(pl.entityIds) ? pl.entityIds : [])
        if (typeof id === "string" && byId.has(id))
          (f.knownBy ??= []).push({
            entityId: id,
            learnedAt: at,
            ...(typeof pl.mode === "string" ? { mode: pl.mode } : {}),
            ...(u.citations[0] ? { citation: u.citations[0] } : {}),
          });
    }
    out.facts = out.facts.filter((f) => f.type !== updateType);
    for (const f of out.facts) {
      if (!f.knownBy?.length) continue;
      const best = new Map<string, NonNullable<FactItem["knownBy"]>[number]>();
      for (const k of f.knownBy) {
        const key = `${k.entityId}\u0000${k.mode ?? ""}`;
        const cur = best.get(key);
        if (!cur || comparePoints(k.learnedAt, cur.learnedAt) < 0) best.set(key, k);
      }
      f.knownBy = [...best.values()].sort(
        (a, b) => comparePoints(a.learnedAt, b.learnedAt) || a.entityId.localeCompare(b.entityId),
      );
    }
    if (m.statement || m.served)
      for (const f of out.facts) {
        const payload = (f.payload ?? {}) as Record<string, unknown>;
        const t =
          m.statement?.({ type: f.type, payload }) ??
          m.served?.({ type: f.type, payload, entities: f.entities }) ??
          null;
        if (t) f.template = t;
      }
    const links: { a: string; b: string; at: Point; citations: Citation[] }[] = [];
    for (const l of sameAs) {
      const at = pt(l["learned_block"], l["learned_offset"]);
      const citations = ranges(l["citations"]);
      const a = String(l["entity_a"]);
      const b = String(l["entity_b"]);
      if (!at || !citations || !byId.has(a) || !byId.has(b)) continue;
      // Not before the whole reveal block is read: the cited mention can end mid-sentence.
      const end = blockEnd(citations.reduce((x, c) => later(x, c.end), at));
      if (!within(end)) continue;
      links.push({ a, b, at: end, citations });
    }
    if (m.sameAsFact)
      for (const l of links)
        out.facts.push({
          id: `fct_sameas_${l.a}_${l.b}`,
          facet: m.id,
          type: m.sameAsFact,
          entities: [l.a, l.b],
          learnedAt: l.at,
          citations: l.citations,
          allCitationsRequired: true,
          scope: "bounded",
          provenance: "text",
          payload: { aId: l.a, bId: l.b },
          template: `{{${l.a}}} and {{${l.b}}} are revealed to be the same.`,
        });
  }

  /**
   * Reveal pairs for one run (BND-29a, FIC-6), from every row the run has, whether or not a first run
   * has served it yet: the screen must know a reveal before the reader's boundary can pass it.
   */
  private pairs(
    run: RunRow,
    all: Items,
    sameAs: Record<string, unknown>[],
    target: TextView,
    pt: (b: unknown, o: unknown) => Point | null,
  ): RevealPair[] {
    const m = this.facets?.get(run.facet);
    if (!m?.reveals) return [];
    const out: RevealPair[] = [];
    const byId = new Map(all.entities.map((e) => [e.id, e]));
    const blockEnd = (p: Point): Point => ({ seq: p.seq, offset: target.blocks[p.seq]?.text.length ?? p.offset });
    const phrases = m.reveals.links;
    for (const l of sameAs) {
      const at = pt(l["learned_block"], l["learned_offset"]);
      const a = String(l["entity_a"]);
      const b = String(l["entity_b"]);
      if (!at || !byId.has(a) || !byId.has(b)) continue;
      out.push({
        id: `rvl_${m.id}_${a}_${b}`,
        facet: m.id,
        a: { entityId: a },
        b: { entityId: b },
        links: phrases,
        roleWords: [],
        established: blockEnd(at),
      });
    }
    // A late alias (a name the text gives an entity well after the reader meets it): before it is learned,
    // "X is really <alias>" is a reveal, and the alias's forms are matched as written.
    for (const a of all.aliases) {
      const e = byId.get(a.entityId);
      if (!e || a.learnedAt.seq <= e.firstSeen.seq) continue;
      const known = new Set(
        [
          e.name,
          ...all.aliases
            .filter((x) => x.entityId === e.id && comparePoints(x.learnedAt, a.learnedAt) < 0)
            .map((x) => x.text),
        ].flatMap((n) => nameWords(n)),
      );
      const words = nameWords(a.text);
      if (words.length === 0 || words.every((w) => known.has(w))) continue;
      out.push({
        id: `rvl_${m.id}_alias_${e.id}_${hashText(a.text)}`,
        facet: m.id,
        a: { entityId: e.id },
        b: { names: [a.text] },
        links: phrases,
        roleWords: [],
        established: blockEnd(a.learnedAt),
      });
    }
    if (m.reveals.fact)
      for (const f of all.facts) {
        if (f.facet !== m.id) continue;
        const r = m.reveals.fact({
          type: f.type,
          payload: (f.payload ?? {}) as Record<string, unknown>,
          entities: f.entities,
        });
        if (!r || !byId.has(r.a) || (typeof r.b === "string" && !byId.has(r.b))) continue;
        const base = { facet: m.id, a: { entityId: r.a }, links: phrases, established: blockEnd(f.learnedAt) };
        const b = typeof r.b === "string" ? r.b : null;
        const { words, others } = sortRevealWords(r.roleWords, [r.a, ...(b ? [b] : [])], all, f.learnedAt);
        if (b) out.push({ ...base, id: `rvl_${f.id}`, b: { entityId: b }, roleWords: words });
        else if (words.length) out.push({ ...base, id: `rvl_${f.id}`, b: { role: words[0]! }, roleWords: words });
        for (const o of others) out.push({ ...base, id: `rvl_${f.id}_${o}`, b: { entityId: o }, roleWords: [] });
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
        // A first run's reveal pairs come from everything it has, not only what it serves yet.
        if (limit) items.reveals = this.resolve(run, target, carry, null).reveals;
        out.entities.push(...items.entities);
        out.aliases.push(...items.aliases);
        out.facts.push(...items.facts);
        out.snapshots.push(...items.snapshots);
        out.reveals.push(...items.reveals);
      }
    }
    if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, out);
    return out;
  }

  /**
   * Reveal pairs the facets derive for a book and version (BND-29a). Unbounded: only the bounded layer's
   * screen reads them, through the app's `reveals` dependency, and never sends them to a client.
   */
  reveals(bookId: string, version: string): readonly RevealPair[] {
    return this.served(bookId, version).reveals;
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

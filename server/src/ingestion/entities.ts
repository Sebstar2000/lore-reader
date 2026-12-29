// SPDX-License-Identifier: AGPL-3.0-only
// The entity registry (ING-27 to ING-31). The registry pass reports names in reading order; this module
// turns each mention into one outcome against the registry as of the step's horizon: an existing entity,
// a new entity, or ambiguous. The rules are conservative:
// - deterministic merging joins only names that normalise to the same full name, with titles and
//   honorifics removed by language rules; never on a bare surname or given name (ING-29);
// - a bare name matching part of a known name is a proposal and creates nothing until a model check (the
//   pass naming it as an alias) or an admin resolves it;
// - first points only ever move earlier (ING-30);
// - a late reveal that two known entities are one is a same-as link stamped at the reveal, never a merge
//   (ING-31). Merges are only for duplicates extraction created, by an admin, and can be reverted.
// Entity ids derive from the book, facet, kind and first normalised name, so they are stable across runs
// and content versions.
import { createHash } from "node:crypto";
import { comparePoints, type Locator, type Point, type TextRange } from "@lore/api";
import { tokenize } from "../boundary/terms.ts";

/** Titles and honorifics dropped before comparing full names (English; other languages add theirs). */
const honorifics: Record<string, ReadonlySet<string>> = {
  en: new Set(
    (
      "mr mrs miss ms mx dr doctor sir dame lady lord madam madame master mister captain capt colonel col " +
      "general gen major lieutenant lt sergeant sgt professor prof reverend rev father sister brother saint st " +
      "king queen prince princess duke duchess count countess baron baroness the"
    ).split(" "),
  ),
};
const suffixes: ReadonlySet<string> = new Set(["jr", "sr", "junior", "senior", "esq", "ii", "iii"]);

/** The comparable tokens of a name: folded, without leading titles or trailing suffixes. */
export function nameTokens(name: string, lang = "en"): string[] {
  const titles = honorifics[lang] ?? honorifics["en"]!;
  const t = tokenize(name).map((x) => x.norm.replace(/\.$/, ""));
  let a = 0;
  while (a < t.length - 1 && titles.has(t[a]!)) a++;
  let b = t.length;
  while (b > a + 1 && suffixes.has(t[b - 1]!)) b--;
  return t.slice(a, b);
}

export const normaliseName = (name: string, lang = "en"): string => nameTokens(name, lang).join(" ");

export function entityId(bookId: string, facet: string, kind: string, norm: string): string {
  return `ent_${createHash("sha256").update(`${bookId}\u0000${facet}\u0000${kind}\u0000${norm}`).digest("base64url").slice(0, 22)}`;
}

/** What a registry step stores after validation: the outcomes, in order (replayed by materialisation). */
export type RegistryOp =
  | {
      op: "mention";
      entityId: string;
      kind: string;
      name: string;
      at: TextRange;
      point: Point;
      present: boolean;
      unitId: string | null;
    }
  | { op: "alias"; entityId: string; text: string; at: TextRange; point: Point; unitId: string | null; by: "model" }
  /** `at` is the evidence; `learned` is where the reader knows it, when that is after the evidence. */
  | { op: "same-as"; a: string; b: string; at: TextRange; point: Point; learned?: Locator }
  | {
      op: "proposal";
      name: string;
      kind: string;
      candidates: string[];
      at: TextRange;
      point: Point;
      unitId: string | null;
    };

/** An entity as the registry knows it at a horizon (from the bounded layer at that point). */
export interface KnownEntity {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
}

export interface Mention {
  name: string;
  kind: string;
  at: TextRange;
  point: Point;
  present: boolean;
  unitId: string | null;
  /** The entity the pass says this name is another name for (a model check, ING-29). */
  aliasOf: string | null;
  /** The entity the text reveals this one to be the same as, here (ING-31). */
  sameAs: string | null;
}

/**
 * Resolves a step's mentions to registry outcomes. `known` is the registry as of the step's horizon;
 * entities created earlier in the same step join it as they are made. `aliasOf` and `sameAs` name an
 * entity id (from a handle) or a name already resolved. `alike` lists each new entity whose name ends like
 * that of one already there: possibly one person under two names, for a model to say (ING-29).
 */
export function resolveMentions(
  d: { bookId: string; facet: string; lang?: string; people?: ReadonlySet<string> },
  known: readonly KnownEntity[],
  mentions: readonly Mention[],
): {
  ops: RegistryOp[];
  rejected: { name: string; rule: string }[];
  alike: { name: string; kind: string; like: string }[];
} {
  // A description of a person with no name in it ("the doctor") is an alias where the model says so, but the
  // next one may be somebody else, so it is never matched by its words alone.
  const passing = (kind: string, name: string): boolean => !!d.people?.has(kind) && !/\p{Lu}/u.test(name);
  const reg = known.map((e) => ({
    ...e,
    norms: new Set([e.name, ...e.aliases.filter((n) => !passing(e.kind, n))].map((n) => normaliseName(n, d.lang))),
  }));
  const ops: RegistryOp[] = [];
  const rejected: { name: string; rule: string }[] = [];
  const alike: { name: string; kind: string; like: string }[] = [];
  const byRef = (ref: string | null): (typeof reg)[number] | undefined => {
    if (!ref) return undefined;
    const n = normaliseName(ref, d.lang);
    return reg.find((e) => e.id === ref) ?? reg.find((e) => e.norms.has(n));
  };
  for (const m of mentions) {
    const norm = normaliseName(m.name, d.lang);
    if (!norm) {
      rejected.push({ name: m.name, rule: "empty-name" });
      continue;
    }
    let e = reg.find((x) => x.kind === m.kind && x.norms.has(norm));
    if (!e && m.aliasOf) {
      const target = byRef(m.aliasOf);
      // A name that shares a word with someone else and none with the target is a slip ("Ada Vane" given as
      // another name of Mr. Pell when a Mr. Vane is known): two people made one is worse than one made two.
      const shares = (x: (typeof reg)[number]): boolean =>
        norm.split(" ").some((w) => [...x.norms].some((n) => n.split(" ").includes(w)));
      const slip = target && !shares(target) && reg.some((x) => x.kind === m.kind && x !== target && shares(x));
      if (slip) rejected.push({ name: m.name, rule: "alias-of-another-name" });
      else if (target && target.kind === m.kind) {
        ops.push({
          op: "alias",
          entityId: target.id,
          text: m.name.trim(),
          at: m.at,
          point: m.point,
          unitId: m.unitId,
          by: "model",
        });
        if (!passing(m.kind, m.name)) target.norms.add(norm);
        e = target;
      }
    }
    if (!e) {
      const words = norm.split(" ");
      const candidates =
        words.length === 1
          ? reg.filter((x) => x.kind === m.kind && [...x.norms].some((n) => n.split(" ").includes(words[0]!)))
          : [];
      if (candidates.length > 0) {
        ops.push({
          op: "proposal",
          name: m.name.trim(),
          kind: m.kind,
          candidates: candidates.map((c) => c.id),
          at: m.at,
          point: m.point,
          unitId: m.unitId,
        });
        continue;
      }
      const last = words.at(-1);
      for (const x of reg)
        if (x.kind === m.kind && [...x.norms].some((n) => n.split(" ").at(-1) === last))
          alike.push({ name: m.name.trim(), kind: m.kind, like: x.name });
      const id = entityId(d.bookId, d.facet, m.kind, norm);
      e = { id, kind: m.kind, name: m.name.trim(), aliases: [], norms: new Set([norm]) };
      reg.push(e);
    }
    ops.push({
      op: "mention",
      entityId: e.id,
      kind: e.kind,
      name: m.name.trim(),
      at: m.at,
      point: m.point,
      present: m.present,
      unitId: m.unitId,
    });
    if (m.sameAs) {
      const other = byRef(m.sameAs);
      if (!other) rejected.push({ name: m.name, rule: "same-as-unknown" });
      else if (other.id !== e.id) {
        const [a, b] = [e.id, other.id].sort() as [string, string];
        ops.push({ op: "same-as", a, b, at: m.at, point: m.point });
      }
    }
  }
  return { ops, rejected, alike };
}

export interface RegistryDecision {
  id: string;
  kind: "merge" | "separate";
  /** merge: `{ from, into }` (duplicate entities) or `{ name, kind, into }` (a proposal accepted). separate: `{ name, kind }`. */
  subject: { from?: string; into?: string; name?: string; kind?: string };
}

export interface BuiltEntity {
  id: string;
  kind: string;
  name: string;
  first: { loc: Locator; point: Point };
  present: { loc: Locator; point: Point } | null;
  unitFirst: Record<string, Locator>;
  citations: TextRange[];
}

export interface BuiltAlias {
  entityId: string;
  text: string;
  learned: { loc: Locator; point: Point };
  unitLearned: Record<string, Locator>;
  citations: TextRange[];
}

export interface BuiltRegistry {
  entities: BuiltEntity[];
  aliases: BuiltAlias[];
  sameAs: { a: string; b: string; learned: Locator; point: Point; citations: TextRange[] }[];
  events: { kind: string; entities: string[]; evidence: unknown; decidedBy: string }[];
  proposals: { name: string; kind: string; candidates: string[]; point: Point; at: TextRange }[];
}

const earlier = (a: Point, b: Point): boolean => comparePoints(a, b) < 0;

/**
 * Replays registry ops in reading order, with admin decisions, into entities, aliases and same-as links.
 * Every update takes the minimum first point (ING-30, ING-I4).
 */
export function buildRegistry(
  d: { bookId: string; facet: string; lang?: string },
  ops: readonly RegistryOp[],
  decisions: readonly RegistryDecision[],
): BuiltRegistry {
  const out: BuiltRegistry = { entities: [], aliases: [], sameAs: [], events: [], proposals: [] };
  const ents = new Map<string, BuiltEntity>();
  const aliases = new Map<string, BuiltAlias>();
  const merged = new Map<string, string>();
  for (const dec of decisions)
    if (dec.kind === "merge" && dec.subject.from && dec.subject.into) merged.set(dec.subject.from, dec.subject.into);
  const root = (id: string): string => {
    let x = id;
    for (let i = 0; i < 10 && merged.has(x); i++) x = merged.get(x)!;
    return x;
  };
  const addAlias = (entityId: string, text: string, at: TextRange, point: Point, unitId: string | null): void => {
    const key = `${entityId}\u0000${text}`;
    const cur = aliases.get(key);
    if (!cur) {
      aliases.set(key, {
        entityId,
        text,
        learned: { loc: at.end, point },
        unitLearned: unitId ? { [unitId]: at.end } : {},
        citations: [at],
      });
      return;
    }
    if (earlier(point, cur.learned.point)) cur.learned = { loc: at.end, point };
    if (unitId && !cur.unitLearned[unitId]) cur.unitLearned[unitId] = at.end;
  };
  const accepted = new Map<string, string>();
  const separated = new Set<string>();
  for (const dec of decisions) {
    if (dec.kind === "merge" && dec.subject.name && dec.subject.into)
      accepted.set(`${dec.subject.kind}\u0000${normaliseName(dec.subject.name, d.lang)}`, dec.subject.into);
    if (dec.kind === "separate" && dec.subject.name)
      separated.add(`${dec.subject.kind}\u0000${normaliseName(dec.subject.name, d.lang)}`);
  }
  for (const op of ops) {
    if (op.op === "mention") {
      const id = root(op.entityId);
      const e = ents.get(id);
      if (!e) {
        ents.set(id, {
          id,
          kind: op.kind,
          name: op.name,
          first: { loc: op.at.end, point: op.point },
          present: op.present ? { loc: op.at.end, point: op.point } : null,
          unitFirst: op.unitId ? { [op.unitId]: op.at.end } : {},
          citations: [op.at],
        });
        out.events.push({ kind: "create", entities: [id], evidence: { at: op.at }, decidedBy: "rule" });
      } else {
        if (earlier(op.point, e.first.point)) e.first = { loc: op.at.end, point: op.point };
        if (op.present && (!e.present || earlier(op.point, e.present.point)))
          e.present = { loc: op.at.end, point: op.point };
        if (op.unitId && !e.unitFirst[op.unitId]) e.unitFirst[op.unitId] = op.at.end;
      }
      if (id !== op.entityId) addAlias(id, op.name, op.at, op.point, op.unitId);
    } else if (op.op === "alias") {
      const id = root(op.entityId);
      if (!ents.has(id)) continue;
      addAlias(id, op.text, op.at, op.point, op.unitId);
      out.events.push({ kind: "alias", entities: [id], evidence: { text: op.text, at: op.at }, decidedBy: op.by });
    } else if (op.op === "same-as") {
      const [a, b] = [root(op.a), root(op.b)].sort() as [string, string];
      if (a === b || !ents.has(a) || !ents.has(b)) continue;
      const link = { a, b, learned: op.learned ?? op.at.end, point: op.point, citations: [op.at] };
      const had = out.sameAs.findIndex((s) => s.a === a && s.b === b);
      if (had >= 0) {
        // Found twice (the registry pass and the same-person check, ING-31): the earlier reveal stands.
        if (earlier(op.point, out.sameAs[had]!.point)) out.sameAs[had] = link;
        continue;
      }
      out.sameAs.push(link);
      out.events.push({ kind: "same-as", entities: [a, b], evidence: { at: op.at }, decidedBy: "model" });
    } else {
      const key = `${op.kind}\u0000${normaliseName(op.name, d.lang)}`;
      const into = accepted.get(key);
      if (into && ents.has(root(into))) {
        addAlias(root(into), op.name, op.at, op.point, op.unitId);
        out.events.push({
          kind: "alias",
          entities: [root(into)],
          evidence: { text: op.name, at: op.at },
          decidedBy: "admin",
        });
      } else if (separated.has(key)) {
        const id = entityId(d.bookId, d.facet, op.kind, normaliseName(op.name, d.lang));
        const e = ents.get(id);
        if (!e) {
          ents.set(id, {
            id,
            kind: op.kind,
            name: op.name,
            first: { loc: op.at.end, point: op.point },
            present: null,
            unitFirst: op.unitId ? { [op.unitId]: op.at.end } : {},
            citations: [op.at],
          });
          out.events.push({ kind: "create", entities: [id], evidence: { at: op.at }, decidedBy: "admin" });
        } else if (earlier(op.point, e.first.point)) e.first = { loc: op.at.end, point: op.point };
      } else if (
        !out.proposals.some((p) => p.kind === op.kind && normaliseName(p.name, d.lang) === key.split("\u0000")[1])
      ) {
        out.proposals.push({ name: op.name, kind: op.kind, candidates: op.candidates, point: op.point, at: op.at });
        out.events.push({
          kind: "proposal",
          entities: op.candidates,
          evidence: { name: op.name, kind: op.kind, at: op.at },
          decidedBy: "rule",
        });
      }
    }
  }
  for (const [from, into] of merged)
    if (ents.has(root(into)))
      out.events.push({ kind: "merge", entities: [root(into), from], evidence: {}, decidedBy: "admin" });
  out.entities = [...ents.values()];
  // An alias is never learned before its entity is first seen.
  out.aliases = [...aliases.values()].filter((a) => {
    const e = ents.get(a.entityId);
    if (!e) return false;
    if (earlier(a.learned.point, e.first.point)) a.learned = { ...e.first };
    return normaliseName(a.text, d.lang) !== normaliseName(e.name, d.lang);
  });
  return out;
}

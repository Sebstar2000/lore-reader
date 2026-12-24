// SPDX-License-Identifier: AGPL-3.0-only
// The thin facet registry (D23, facet contract in genres/README). Release 1 has two knowledge modules,
// fiction (`narrative`, M16) and philosophy (`ideas`, M21); each registers one `FacetModule` here at its
// milestone. Area code reads declarations from the registry and never branches on a facet's or a genre's
// name. There is no versioned third-party contract until the third genre (D23).
//
// A module declares its entity kinds, fact types with payload schemas, snapshot kinds, passes with their
// cost models and instructions, and the terms it contributes. The framework does everything else:
// scheduling, input assembly, the provider calls, citation resolution, validation, lint, quotation
// detection, the registry and materialisation (ingestion §6.3).
import type { Locator, Point, TextRange } from "@lore/api";
import type { PortableSchema } from "../ai/schema.ts";
import type { CostModel } from "./estimate.ts";
import type { HorizonRule } from "../boundary/horizon.ts";

export interface FactTypeDecl {
  /** Namespaced by facet id: `narrative.event`. */
  type: string;
  schema: PortableSchema;
  description: string;
  /** Checked for support by a verification call (ING-25, ING-O2). */
  verify?: boolean;
  /** A composite fact: learnedAt is the end of the latest citation, and every citation must be in bounds. */
  composite?: boolean;
  storyTime?: boolean;
  knownBy?: boolean;
  /**
   * Modes a `knownBy` entry may carry (data model §5: facet-declared, for example witnessed or told). With
   * modes declared, each entry the model gives must name one.
   */
  knownByModes?: string[];
  /** The model may flag a fact as common knowledge in the story world (data model §5 `common`). */
  common?: boolean;
  /**
   * Payload fields holding entity references (an entity handle, or a list of them). The framework resolves
   * them to entity ids, checks each is first seen by the fact's stamp, and adds them to the fact's
   * entities, so payload text never has to name an entity (FIC-D3). Names end in `Id` or `Ids`, which keeps
   * them out of served text.
   */
  entityFields?: string[];
  /** Says something about its entities worth showing where a reader asks who or what one is (EXP-18). */
  about?: boolean;
  /**
   * Payload fields that hold handles of facts the pass was given ("premises[].claimId"): the framework
   * rewrites each handle to that fact's id, and rejects the item when a handle is not one it was given.
   */
  factRefs?: string[];
  /** The fact types those handles may name (a reply names an objection); any type when absent. */
  refTypes?: string[];
  /**
   * Payload fields that quote the text ("quote", "premises[].quote"). A quote that starts inside a
   * citation and runs past its end widens that citation to cover it, so the stamp moves later, never earlier.
   */
  quoteFields?: string[];
}

/** A `knownBy` entry as stored: who in the story knows a fact, from which reading point (data model §5). */
export interface KnownByEntry {
  entityId: string;
  learnedAt: Locator;
  mode?: string;
  citation?: TextRange;
}

/** One materialised fact of a section, as a facet's deterministic derivations see it (N5). */
export interface SectionFact {
  id: string;
  type: string;
  /** With entity fields already resolved to entity ids. */
  payload: Record<string, unknown>;
  entities: string[];
  learned: Locator;
  learnedPoint: Point;
  citations: { range: TextRange; start: Point; end: Point }[];
  knownBy: KnownByEntry[];
}

/** A reveal pair a facet derives from one fact (BND-29a): `b` is an entity id or a role. */
export interface FactReveal {
  a: string;
  b: string | { role: string };
  roleWords: string[];
}

export interface SnapshotKindDecl {
  kind: string;
  description: string;
  /**
   * What a snapshot of this kind is about: the book (default), or one entity of these kinds (a dossier).
   * Validation rejects any other subject.
   */
  subjects?: "book" | { entityKinds: string[] };
  /**
   * The book voice speaks from the latest in-bounds snapshot of this kind (CONV-3): about the book always,
   * about an entity when the question names it. Character voices never get these unless they declare them.
   */
  bookVoice?: boolean;
}

/**
 * A voice a facet declares (facet contract part 5, CONV-2, CONV-6): which identity its entities speak as,
 * the stances it offers, the persona data it speaks from and the horizon that narrows what it knows. The
 * conversation engine reads only this; it never looks at a facet's or a genre's name.
 */
export interface VoiceDecl {
  /** The identity kind: picks the `voice-<identity>` template. */
  identity: string;
  /** The entity kinds that speak as this identity; left out for a voice that is not an entity. */
  entityKinds?: string[];
  /**
   * For a voice that is not an entity: the book's `author`, or the `book` itself, whose stances and persona
   * data here add to the ones every book voice has. Offered where the book's profile enables the facet.
   */
  speaker?: "author" | "book";
  stances: string[];
  defaultStance: string;
  /** One line for the voice picker. */
  description: string;
  persona: {
    /** Snapshot kinds about the voice's own entity. */
    snapshots?: string[];
    /** Fact types that hold the voice's own words, as samples of how it speaks (CONV-4). */
    samples?: string[];
    /** Fact types about the voice's own entity to always include, the latest first. */
    facts?: string[];
    /** Fact types to draw on where they bear on the question, the nearest first. */
    matching?: string[];
    /** Name the question's words that occur nowhere in what the voice may use, so it says so (G5). */
    absentWords?: boolean;
  };
  /** The horizon rule (BND-22), by its id in `horizons`. */
  horizon?: string;
  /**
   * What an entity with no real-person classification counts as (S2, CONV-35): `none` for a kind whose
   * members are invented, `living-public` (the default) for a kind whose members are people.
   */
  unclassified?: "none" | "living-public";
  policies?: { political?: boolean; datedViews?: boolean; outsideKnowledge?: boolean };
  /** Stances that may add labelled outside considerations, where the instance allows them (G3, CONV-41). */
  outsideStances?: string[];
}

export interface EntityKindDecl {
  kind: string;
  description: string;
  /** Optional per-kind fields (data model §5), linted like fact payloads. */
  payloadSchema?: PortableSchema;
  /**
   * What the kind's names and aliases add to the future-terms set (facet contract §4): `name` (the
   * default) adds each one; `rare` only those with a word of six letters or more outside the language's
   * common-word list (ING-35), so a concept called "virtue" never hides the word; `none` adds nothing.
   */
  terms?: "name" | "rare" | "none";
  /**
   * The kind's names are people's: a new name that ends like a known one ("Tobias Vane" beside "Vane") is
   * asked about once more before it makes a second entity (ING-29).
   */
  people?: boolean;
  /**
   * This kind names people an admin may classify (SRV-44), and how one without a decision counts: `none`
   * for people of a story, `historical` for the thinkers a text reports. Kinds without it are never listed.
   */
  realPerson?: "none" | "historical" | "living-public";
}

export interface LatestReads {
  type: string;
  scope: "latest";
  /** Payload fields that say two facts are versions of one thing (a question and its holder). */
  by: string[];
  max: number;
}

export interface PassDecl {
  id: string;
  /** `local`: per section (or window), in parallel. `progressive`: strictly in reading order (D14). */
  kind: "local" | "progressive";
  /** Bumped when the instructions change, so cached results are not reused (ING-3). */
  promptVersion: string;
  /** What the model is asked to do, in the facet's words; the framework adds the text and output rules. */
  instructions: string;
  facts?: string[];
  snapshots?: string[];
  cost: CostModel;
  /**
   * The cost of support verification for this pass's checked facts (ING-25). Without it the framework
   * assumes three times the pass's output in and a quarter of it out.
   */
  verifyCost?: CostModel;
  maxOutputTokens?: number;
  /**
   * Progressive step boundaries (ING-16): section ends always; also every N blocks, at least every N
   * words, and at the end of each unit of the listed kinds.
   */
  granularity?: { everyBlocks?: number; everyWords?: number; unitEnds?: string[] };
  /** Local passes: windows of at most about this many words (smaller than the context allows, ING-22). */
  windowWords?: number;
  /**
   * Facts of this facet the pass is given, each with a handle it may cite (ING-21 within a facet). The
   * step waits for the local steps that produce them in its section. `window`: facts cited in the step's
   * own blocks; `new`: learned since the previous progressive step; `all`: every one in bounds at the
   * step's horizon; `latest`: only the facts none of the others replaced (one names another through its
   * factRefs, or has the same `by` fields and entities and comes later), and at most `max` of them, those
   * nearest the step's own words first, so what a step reads stays the same size however long the book is.
   */
  reads?: ({ type: string; scope: "window" | "new" | "all" } | LatestReads)[];
  /**
   * Progressive snapshot passes: also one unit-scoped step for each unit of these kinds, which sees only
   * that unit's text (no earlier snapshots, no registry), so the per-unit policy has a summary to serve
   * that draws on nothing the reader skipped (data model §8, BND-12).
   */
  unitSnapshots?: string[];
  /**
   * Every step of this pass must yield a valid book-subject snapshot (unit steps: one for their unit), or
   * the step is invalid and tried again. A run that ends without them fails instead of reaching `full`
   * with gaps (PHIL-3).
   */
  snapshotRequired?: boolean;
  /**
   * Progressive passes only: knowledge updates (data model §5). The step sees earlier facts of these types
   * (the most recent `max` about entities its text names, default 30) by handle, and may record, cited,
   * that an entity learns one (with a declared knownBy mode) or that it becomes common knowledge. Stored as
   * `<facet>.knowledge-update` facts and folded into the fact they name when served. With `verify`, each
   * update is checked at its own point (ING-25).
   */
  updates?: { types: string[]; max?: number; verify?: boolean };
}

export interface FacetModule {
  id: string;
  /** Semver of the module. */
  version: string;
  /** Bumped when a change needs re-extraction (ING-43); other version changes keep runs current. */
  extractionVersion: number;
  entityKinds: EntityKindDecl[];
  factTypes: FactTypeDecl[];
  snapshotKinds?: SnapshotKindDecl[];
  /** The cheap progressive registry pass (ING-28): names, aliases and first points of these kinds. */
  registry?: { promptVersion: string; instructions: string; cost: CostModel };
  passes: PassDecl[];
  /** Attributed quotations (ING-32, ING-33) as `<facet>.quotation` facts, speakers of these kinds. */
  quotations?: { speakerKinds: string[]; promptVersion: string; cost: CostModel };
  /** Facets whose output this one reads (ING-21). */
  dependsOn?: string[];
  /** Reads apparatus as well as counting text (ING-23), for a declared reason. */
  apparatus?: { reason: string };
  /**
   * Lint hits per model step above which a model binding is flagged for this facet (ING-36): the model
   * recalls the book rather than reading the text it is given. Default 0.1.
   */
  lintThreshold?: number;
  /** Share of a step's items that may be rejected before the step fails (ING-20). Default 0.5. */
  rejectShare?: number;
  /** Terms contributed to the future-terms set beyond registry names and aliases (facet contract §4). */
  terms?: (fact: { type: string; payload: unknown }) => string[];
  /** Entity kinds that are voices (BND-18). */
  voiceKinds?: string[];
  /** The voices those entities, or the facet itself, speak as (CONV-2). */
  voices?: VoiceDecl[];
  /** Horizon rules by id, namespaced by facet (`narrative.character`): pure (BND-22). */
  horizons?: Record<string, HorizonRule>;
  /**
   * Facts of this type mark where an entity is first on the page: an entity's `firstPresent` is the
   * earliest of the registry's presence and these facts' stamps (FIC-2: derived from appearances, never
   * from extraction order; ING-30: only ever earlier).
   */
  presence?: { type: string; field: string };
  /**
   * Deterministic derivations over one section's facts (fiction N5): extra `knownBy` entries per fact id,
   * for example witnessed entries for the present participants of an event. Pure: it sees only the facts
   * given (ING-I2).
   */
  deriveKnownBy?: (facts: readonly SectionFact[]) => Map<string, KnownByEntry[]>;
  /** Same-as links (ING-31) are served as facts of this type, stamped at the reveal (FIC-D1). */
  sameAsFact?: string;
  /**
   * Reveal pairs (BND-29a, FIC-6): every same-as link is a pair, and `fact` may derive one from a fact
   * the text reveals late (a hidden relationship, a culprit). `links` are the linking phrases screened.
   */
  reveals?: {
    links: string[];
    fact?: (f: { type: string; payload: Record<string, unknown>; entities: string[] }) => FactReveal | null;
  };
  /**
   * A fact's statement with typed roles (FIC-D3): text with `{{entityId}}` where each entity goes, for
   * example "{{a}} (from) is the employer of {{b}} (to)". The bounded layer fills in names at the boundary;
   * verification fills in names at the fact's stamp. Null leaves the payload's served words.
   */
  statement?: (f: { type: string; payload: Record<string, unknown> }) => string | null;
  /**
   * The words a voice is given for a fact, in the same `{{entityId}}` form, where the payload's bare
   * strings would lose who holds a view (PHIL-4) or that a premise is reconstructed (PHIL-5). Only for
   * serving: verification still judges `statement`, or the payload itself. `entities` are the fact's own.
   */
  served?: (f: { type: string; payload: Record<string, unknown>; entities: readonly string[] }) => string | null;
  /**
   * The facet's own rules on one candidate fact, after the framework's (schema, citations, learnedAt,
   * lint): return why it is rejected, or null. Pure: it sees the payload, the kinds of the entities it
   * names and the text of the step's blocks, never stored knowledge (ING-I2).
   */
  check?: (fact: { type: string; payload: unknown; entityKinds: string[]; text: string }) => string | null;
}

export class FacetRegistry {
  private readonly modules = new Map<string, FacetModule>();

  register(m: FacetModule): void {
    if (this.modules.has(m.id)) throw new Error(`facet ${m.id} is registered twice`);
    for (const t of m.factTypes)
      if (!t.type.startsWith(`${m.id}.`)) throw new Error(`fact type ${t.type} is not in the ${m.id} namespace`);
    for (const k of m.entityKinds)
      if (!k.kind.startsWith(`${m.id}.`)) throw new Error(`entity kind ${k.kind} is not in the ${m.id} namespace`);
    for (const t of m.factTypes)
      for (const f of t.entityFields ?? [])
        if (!/^(?:.*Ids?)$/.test(f)) throw new Error(`entity field ${t.type}.${f} must end in Id or Ids`);
    for (const decl of [m.presence?.type, m.sameAsFact])
      if (decl && !m.factTypes.some((t) => t.type === decl)) throw new Error(`undeclared fact type ${decl}`);
    for (const p of m.passes)
      for (const f of p.facts ?? [])
        if (!m.factTypes.some((t) => t.type === f)) throw new Error(`pass ${p.id} produces undeclared type ${f}`);
    for (const k of m.snapshotKinds ?? [])
      if (k.subjects && k.subjects !== "book")
        for (const e of k.subjects.entityKinds)
          if (!m.entityKinds.some((x) => x.kind === e))
            throw new Error(`snapshot kind ${k.kind} is about undeclared entity kind ${e}`);
    for (const p of m.passes) {
      if (p.updates && p.kind !== "progressive")
        throw new Error(`pass ${p.id}: knowledge updates need a progressive pass`);
      for (const t of p.updates?.types ?? [])
        if (!m.factTypes.some((x) => x.type === t && x.knownBy))
          throw new Error(`pass ${p.id} updates ${t}, which has no knownBy`);
      for (const r of p.reads ?? [])
        if (!m.factTypes.some((t) => t.type === r.type))
          throw new Error(`pass ${p.id} reads undeclared type ${r.type}`);
      for (const k of p.snapshots ?? [])
        if (!(m.snapshotKinds ?? []).some((x) => x.kind === k))
          throw new Error(`pass ${p.id} writes undeclared snapshot kind ${k}`);
      if (p.unitSnapshots && (p.kind !== "progressive" || !(p.snapshots ?? []).length))
        throw new Error(`pass ${p.id}: unit snapshots need a progressive pass with snapshots`);
    }
    for (const id of Object.keys(m.horizons ?? {}))
      if (!id.startsWith(`${m.id}.`)) throw new Error(`horizon ${id} is not in the ${m.id} namespace`);
    for (const x of m.voices ?? []) {
      if (!x.stances.includes(x.defaultStance))
        throw new Error(`voice ${x.identity} does not offer its default stance`);
      if (x.horizon && !m.horizons?.[x.horizon]) throw new Error(`voice ${x.identity} names undeclared ${x.horizon}`);
      for (const k of x.entityKinds ?? [])
        if (!m.voiceKinds?.includes(k))
          throw new Error(`voice ${x.identity} speaks for ${k}, which is not a voice kind`);
      for (const k of x.persona.snapshots ?? [])
        if (!(m.snapshotKinds ?? []).some((s) => s.kind === k))
          throw new Error(`voice ${x.identity} speaks from undeclared snapshot kind ${k}`);
      for (const k of [...(x.persona.samples ?? []), ...(x.persona.facts ?? []), ...(x.persona.matching ?? [])])
        if (!(m.quotations && k === quotationType(m.id)) && !m.factTypes.some((t) => t.type === k))
          throw new Error(`voice ${x.identity} speaks from undeclared fact type ${k}`);
    }
    this.modules.set(m.id, m);
  }

  get(id: string): FacetModule | undefined {
    return this.modules.get(id);
  }

  has(id: string): boolean {
    return this.modules.has(id);
  }

  all(): FacetModule[] {
    return [...this.modules.values()];
  }

  /**
   * Snapshot kinds the book voice speaks from (CONV-3): `book` about the book (a recap), `named` about an
   * entity the question names (a dossier).
   */
  bookVoiceSnapshots(): { book: string[]; named: string[] } {
    const kinds = this.all().flatMap((m) => (m.snapshotKinds ?? []).filter((k) => k.bookVoice));
    return {
      book: kinds.filter((k) => (k.subjects ?? "book") === "book").map((k) => k.kind),
      named: kinds.filter((k) => (k.subjects ?? "book") !== "book").map((k) => k.kind),
    };
  }

  /** The voice an entity of this kind speaks as (CONV-2), if a module declares one. */
  voiceFor(entityKind: string): VoiceDecl | undefined {
    for (const m of this.all()) {
      const x = m.voices?.find((v) => v.entityKinds?.includes(entityKind));
      if (x) return x;
    }
    return undefined;
  }

  /** What the given facets declare for a speaker that is not an entity (the author, the book). */
  voicesFor(speaker: "author" | "book", facets: readonly string[]): VoiceDecl[] {
    return this.all()
      .filter((m) => facets.includes(m.id))
      .flatMap((m) => m.voices?.filter((v) => v.speaker === speaker) ?? []);
  }

  /** A horizon rule by id (BND-22). */
  horizon(id: string): HorizonRule | undefined {
    for (const m of this.all()) if (m.horizons && Object.hasOwn(m.horizons, id)) return m.horizons[id];
    return undefined;
  }

  /** Fact types that say something about an entity on a card (EXP-18). */
  aboutTypes(): string[] {
    return this.all().flatMap((m) => m.factTypes.filter((t) => t.about).map((t) => t.type));
  }

  /** Voice entity kinds across modules, for the bounded layer (BND-18). */
  voiceKinds(): Set<string> {
    return new Set(this.all().flatMap((m) => m.voiceKinds ?? []));
  }
}

/**
 * The framework's knowledge-update fact type in a facet's namespace (data model §5): a later, cited
 * `knownBy` entry or "became common knowledge" for an earlier fact, named by its id. Folded into that
 * fact when served, never served itself.
 */
export const knowledgeUpdateType = (facet: string): string => `${facet}.knowledge-update`;

/** The framework's quotation fact type in a facet's namespace (ING-33). */
export const quotationType = (facet: string): string => `${facet}.quotation`;

/** Structure facets run at import (LIB-18) and are not extraction facets. */
export const structureFacets: ReadonlySet<string> = new Set(["prose", "verse", "script", "units"]);

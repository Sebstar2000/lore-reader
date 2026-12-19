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
import type { PortableSchema } from "../ai/schema.ts";
import type { CostModel } from "./estimate.ts";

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
   * Payload fields that hold handles of facts the pass was given ("premises[].claimId"): the framework
   * rewrites each handle to that fact's id, and rejects the item when a handle is not one it was given.
   */
  factRefs?: string[];
}

export interface SnapshotKindDecl {
  kind: string;
  description: string;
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
   * step's horizon.
   */
  reads?: { type: string; scope: "window" | "new" | "all" }[];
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
  /** Share of a step's items that may be rejected before the step fails (ING-20). Default 0.5. */
  rejectShare?: number;
  /** Terms contributed to the future-terms set beyond registry names and aliases (facet contract §4). */
  terms?: (fact: { type: string; payload: unknown }) => string[];
  /** Entity kinds that are voices (BND-18). */
  voiceKinds?: string[];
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
    for (const p of m.passes) {
      for (const f of p.facts ?? [])
        if (!m.factTypes.some((t) => t.type === f)) throw new Error(`pass ${p.id} produces undeclared type ${f}`);
      for (const r of p.reads ?? [])
        if (!m.factTypes.some((t) => t.type === r.type))
          throw new Error(`pass ${p.id} reads undeclared type ${r.type}`);
      if (p.unitSnapshots && (p.kind !== "progressive" || !(p.snapshots ?? []).length))
        throw new Error(`pass ${p.id}: unit snapshots need a progressive pass with snapshots`);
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

  /** Voice entity kinds across modules, for the bounded layer (BND-18). */
  voiceKinds(): Set<string> {
    return new Set(this.all().flatMap((m) => m.voiceKinds ?? []));
  }
}

/** The framework's quotation fact type in a facet's namespace (ING-33). */
export const quotationType = (facet: string): string => `${facet}.quotation`;

/** Structure facets run at import (LIB-18) and are not extraction facets. */
export const structureFacets: ReadonlySet<string> = new Set(["prose", "verse", "script", "units"]);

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
  /** Progressive step boundary (ING-16): section ends (default) or every N blocks. */
  granularity?: { everyBlocks: number };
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
}

export class FacetRegistry {
  private readonly modules = new Map<string, FacetModule>();

  register(m: FacetModule): void {
    if (this.modules.has(m.id)) throw new Error(`facet ${m.id} is registered twice`);
    for (const t of m.factTypes)
      if (!t.type.startsWith(`${m.id}.`)) throw new Error(`fact type ${t.type} is not in the ${m.id} namespace`);
    for (const k of m.entityKinds)
      if (!k.kind.startsWith(`${m.id}.`)) throw new Error(`entity kind ${k.kind} is not in the ${m.id} namespace`);
    for (const p of m.passes)
      for (const f of p.facts ?? [])
        if (!m.factTypes.some((t) => t.type === f)) throw new Error(`pass ${p.id} produces undeclared type ${f}`);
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

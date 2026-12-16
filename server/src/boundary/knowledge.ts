// SPDX-License-Identifier: AGPL-3.0-only
// Book knowledge as the bounded data layer reads it (data model §5). Ingestion (M15) stores entities,
// aliases, facts and snapshots and registers a `KnowledgeSource` that returns one content version's items
// with their stamps and citations already resolved to points in that version (ING-44); an item whose
// stamp does not resolve is not returned (BND-15). The source is `KnowledgeStore.source()` in
// `ingestion/knowledge.ts`; the evals also run the layer over the synthetic books' truth manifests.
//
// A stamp is the point where the reader has read what establishes the item: the end of an entity's first
// mention, not its start, so a boundary that falls inside a name never serves the name (BND-I3).
import type { Point } from "@lore/api";

export interface Citation {
  start: Point;
  end: Point;
}

export interface EntityItem {
  id: string;
  kind: string;
  name: string;
  firstSeen: Point;
  firstPresent?: Point;
  /** Per unit, the first point where the reader meets the entity in that unit (per-unit policy). */
  unitFirstSeen?: Record<string, Point>;
  unitFirstPresent?: Record<string, Point>;
  /** Server-only (data model §5): never sent to reader clients. */
  realPerson?: "none" | "historical" | "living-public" | "living-private";
  policyRole?: "victim" | "accused" | "convicted" | "perpetrator" | null;
  citations: Citation[];
}

export interface AliasItem {
  entityId: string;
  text: string;
  learnedAt: Point;
  unitLearnedAt?: Record<string, Point>;
  citations: Citation[];
}

export interface FactItem {
  id: string;
  facet: string;
  type: string;
  entities: string[];
  learnedAt: Point;
  citations: Citation[];
  /** Links and relations between passages: dropped if any citation is out of bounds (BND-13). */
  allCitationsRequired?: boolean;
  scope: "bounded" | "hindsight";
  provenance: "text" | "outside";
  payload: unknown;
}

export interface SnapshotItem {
  id: string;
  kind: string;
  subjectId: string;
  asOf: Point;
  scopeKind: "book" | "unit";
  unitId?: string;
  text: string;
  citations: Citation[];
}

export interface KnowledgeSource {
  entities(bookId: string, contentVersion: string): readonly EntityItem[];
  aliases(bookId: string, contentVersion: string): readonly AliasItem[];
  facts(bookId: string, contentVersion: string): readonly FactItem[];
  snapshots(bookId: string, contentVersion: string): readonly SnapshotItem[];
}

/** No knowledge yet (before M15): every knowledge read is empty, never unbounded. */
export const emptyKnowledge: KnowledgeSource = {
  entities: () => [],
  aliases: () => [],
  facts: () => [],
  snapshots: () => [],
};

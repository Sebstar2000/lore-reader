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
import type { PersonClass } from "../policy/classification.ts";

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
  /** What other records of the same person say of them; every restriction holds (S2). */
  also?: PersonClass[];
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
  /** The facet's structured data: server-side only, never served as it is (see `factServedText`). */
  payload: unknown;
  /** The words a voice may be given for this fact; absent means `factServedText(payload)`. */
  text?: string;
  /**
   * Who in the story knows the fact, from which reading point (data model §5; fiction's who knows what).
   * Server-only, for horizons (BND-22, M18): an entry is never earlier than the fact.
   */
  knownBy?: { entityId: string; learnedAt: Point; mode?: string; citation?: Citation }[];
  /** Common knowledge in the story world: known to every entity present from `learnedAt`. */
  common?: boolean;
  /** Where the fact became common knowledge in the story world, when that is later than `learnedAt`. */
  commonAt?: Point;
  /**
   * The facet's statement of the fact with `{{entityId}}` for each entity (typed roles, FIC-D3). The bounded
   * layer fills in names at the boundary and serves it as `text`; ids never reach a client.
   */
  template?: string;
}

/**
 * The served words of a fact payload: its `text` when it has one, otherwise its string values in order.
 * These are the same strings the hindsight lint checks (ING-28), so nothing reaches a prompt that the
 * lint did not see: no keys, numbers, ids (`id`, `…Id`, `…Ids` fields) or registry metadata, and never a
 * serialised object. Facets that want better wording set `text` when they store a fact.
 */
const idKey = /^(?:id|ids|.*Ids?)$/;

export function factServedText(payload: unknown): string {
  if (payload && typeof payload === "object" && typeof (payload as { text?: unknown }).text === "string")
    return (payload as { text: string }).text;
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    // A reconstructed premise is never served as the text's words (PHIL-5).
    else if (v && typeof v === "object" && (v as { implicit?: unknown }).implicit === true) {
      const st = (v as { statement?: unknown }).statement;
      if (typeof st === "string") out.push(`implicit premise (reconstructed): ${st}`);
    } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!idKey.test(k)) walk(x);
  };
  walk(payload);
  return out.join(" · ");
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

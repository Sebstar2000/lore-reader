// SPDX-License-Identifier: AGPL-3.0-only
// The horizon hook (BND-22, BND-23, B10): what one voice may know of what the reader may know. A facet
// declares a rule by id; the bounded layer hands it a book's facts that are already inside the Boundary,
// each with only the in-bounds part of who knows it, and the rule names the ones the voice keeps and the
// stretches of text it was there for. The rule is pure and has no data access of its own, and the layer
// keeps only what it had given (BND-I4), so a horizon can narrow a context and never widen it.
import type { Point } from "@lore/api";
import type { Citation } from "./knowledge.ts";

/** An in-bounds fact as a horizon rule sees it: server-side only, never served in this shape. */
export interface HorizonFact {
  id: string;
  type: string;
  entities: readonly string[];
  stamp: Point;
  citations: readonly Citation[];
  payload: Readonly<Record<string, unknown>>;
  /** Who knows it by the boundary: later entries are left out, and `recorded` says no more than its one bit. */
  knownBy: readonly { entityId: string; mode?: string }[];
  /**
   * Whether the text records, at any point, who comes to know this. With no `knownBy` entry yet it means
   * "nobody the text has shown so far", which is not the same as nothing being recorded: a rule that took
   * one for the other would hand a character a fact before they learn it. Never who, when or how many.
   */
  recorded: boolean;
  /** Common knowledge in the story's world by the boundary. */
  common: boolean;
  hindsight: boolean;
  outside: boolean;
}

export interface HorizonInput {
  /** The voice's entity. */
  entityId: string;
  facts: readonly HorizonFact[];
  /**
   * The section the reader is in, up to the boundary: a stretch of the story still going on there has no
   * end in bounds yet. Null when the whole book is in bounds.
   */
  reading: Citation | null;
}

export interface HorizonOutput {
  /** Ids of the facts the voice knows. */
  facts: ReadonlySet<string>;
  /** Stretches of text the voice was there for, whole blocks, in any order. */
  present: readonly Citation[];
  /** Text the voice may not be shown even where it was there: what facts it does not know rest on. */
  withheld?: readonly Citation[];
  /** The voice's entity and any others the text has shown, in bounds, to be the same one. */
  self: ReadonlySet<string>;
  /**
   * Snapshot kinds the voice may see, about itself only, and only while everything they rest on is text the
   * voice was there for or knows the facts of (the layer checks their citations).
   */
  snapshots: ReadonlySet<string>;
  /** Facts that show how the voice speaks (its own quoted words), most useful first. */
  samples?: readonly string[];
}

export type HorizonRule = (input: HorizonInput) => HorizonOutput;

/** What context assembly asks a resolved horizon. */
export interface HorizonItem {
  id: string;
  kind: "snapshot" | "fact" | "sample" | "block" | "turn" | "selection";
  bookId: string | null;
  entityIds: readonly string[];
  /** The snapshot kind, for a snapshot. */
  type?: string;
  /** The blocks a passage covers. */
  seqs?: readonly number[];
}

/** One voice's horizon at one Boundary: a filter over what the layer serves. */
export interface Horizon {
  id: string;
  keep(c: HorizonItem): boolean;
  /** In-bounds blocks the voice was there for, latest first (for "the page on screen" as the voice knows it). */
  recent?(bookId: string, count: number): number[];
  /** Fact ids that show how the voice speaks, most useful first. */
  samples?: readonly string[];
}

/** The horizon of a voice whose rule cannot be found: nothing is kept (fail closed, B12). */
export const closedHorizon = (id: string): Horizon => ({ id, keep: () => false });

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

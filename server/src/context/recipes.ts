// SPDX-License-Identifier: AGPL-3.0-only
// Context recipes (BND-30): each surface's configuration of the one assembly engine: which layers it
// draws on, the grounding floors, retrieval sizes and its budget profile. A new surface (recaps, "who is
// this?" cards, compare columns, ensemble participants) adds a recipe here, never a second assembler.
import type { QuestionKind } from "./kinds.ts";

export interface Recipe {
  id: string;
  layers: { persona: boolean; history: boolean; grounding: boolean };
  /**
   * Tokens reserved before surplus is shared (BND-35): the persona snapshot, verbatim dialogue samples
   * for character voices, the page on screen, retrieved passages, the last two turns, and each book in a
   * collection. The selection is always included whole or the turn is refused for budget.
   */
  floors: { persona: number; samples: number; page: number; passages: number; history: number; perBook: number };
  retrieve: {
    /** Passages from the vector index. */
    vector: number;
    /** Blocks from lexical search. */
    lexical: number;
    /** Blocks just before the reader point: the page on screen. */
    recent: number;
    /** Blocks either side of a selection. */
    neighbours: number;
    facts: number;
  };
  budget: {
    /** The recipe's own cap on input tokens. */
    cap: number;
    /** The budget by question kind (BND-37); `default` is the safe middle when the kind is unsure. */
    perKind: Record<QuestionKind, number>;
    /** Output reserved from the model's window. */
    maxOutputTokens: number;
    /** Grounding may use at most this share of the in-bounds text: sparse early chapters stay small. */
    dataShare: number;
    /** The window assumed when no chat model is bound (offline tools and evals). */
    fallbackWindow: number;
  };
  /** The longest single block shown, in characters (cut at a word). */
  maxBlockChars: number;
  /** At most this many prior turns are considered. */
  historyTurns: number;
  /** Turns from the end that the history floor keeps (the last two turns, BND-35). */
  historyFloorTurns: number;
  /** A selection is required (ask about this passage). */
  needsSelection: boolean;
}

const base: Omit<Recipe, "id"> = {
  layers: { persona: true, history: true, grounding: true },
  floors: { persona: 800, samples: 400, page: 500, passages: 1200, history: 600, perBook: 300 },
  // The passage that answers a question about an earlier chapter often ranks 9th to 20th by meaning, so the search
  // goes deep and the budget has room for what it finds (BND-37).
  retrieve: { vector: 24, lexical: 8, recent: 6, neighbours: 0, facts: 12 },
  budget: {
    cap: 12_000,
    perKind: { moment: 3_500, detail: 8_000, broad: 8_000, chat: 2_000, default: 8_000 },
    maxOutputTokens: 800,
    dataShare: 0.5,
    fallbackWindow: 32_000,
  },
  maxBlockChars: 1_500,
  historyTurns: 40,
  historyFloorTurns: 2,
  needsSelection: false,
};

export const recipes = {
  /** A conversation turn (CONV-11). */
  chat: { id: "chat", ...base },
  /** Ask about this passage (CONV-17): the selection and the text around it come first. */
  passage: {
    ...base,
    id: "passage",
    // The text around the selection comes before the page on screen, which may be elsewhere.
    floors: { ...base.floors, page: 0 },
    retrieve: { ...base.retrieve, recent: 2, neighbours: 3, vector: 6, lexical: 6 },
    budget: { ...base.budget, perKind: { ...base.budget.perKind, detail: 4_000, broad: 6_000, default: 5_000 } },
    needsSelection: true,
  },
} satisfies Record<string, Recipe>;

export type RecipeId = keyof typeof recipes;

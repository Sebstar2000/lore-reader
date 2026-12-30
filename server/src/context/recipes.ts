// SPDX-License-Identifier: AGPL-3.0-only
// Context recipes (BND-30): each surface's configuration of the one assembly engine: which layers it
// draws on, the grounding floors, retrieval sizes and its budget profile. A new surface (recaps, "who is
// this?" cards, compare columns, ensemble participants) adds a recipe here, never a second assembler.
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
    /** The same, for a question about the moment. */
    moment: number;
    /** Blocks either side of a selection. */
    neighbours: number;
    /** The blocks that use the selected words most, for a turn that explains them. */
    uses: number;
    /** Facts about the voice, and facts the search finds, each. */
    facts: number;
    /** Earlier recaps that bear on the question; a broad one has the whole trail to choose from. */
    recaps: number;
  };
  budget: {
    /**
     * Input tokens for a turn that searches (BND-37). The question's kind says what to look for first, never
     * how much: a real question taken for small talk would otherwise be answered from next to nothing.
     */
    usual: number;
    /** Everything in bounds is sent, with no search to miss it, when the whole input stays within this. An instance may set its own. */
    whole: number;
    /** At most this share of a small model's window, so a local model keeps room and stays quick. */
    windowShare: number;
    /** Output reserved from the model's window. */
    maxOutputTokens: number;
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
  /**
   * The selection is itself what is asked about, a word or a phrase: searches look for it alone, its first
   * mention is looked up, and an instance's own size for sending all of the text does not raise this one.
   */
  term?: boolean;
}

const base: Omit<Recipe, "id"> = {
  layers: { persona: true, history: true, grounding: true },
  floors: { persona: 800, samples: 400, page: 500, passages: 1200, history: 600, perBook: 300 },
  // The passage that answers a question about an earlier chapter often ranks 9th to 20th by meaning, so the search
  // goes deep and the budget has room for what it finds (BND-37).
  retrieve: { vector: 24, lexical: 24, recent: 6, moment: 12, neighbours: 0, uses: 0, facts: 12, recaps: 3 },
  budget: {
    usual: 16_000,
    whole: 16_000,
    windowShare: 0.6,
    maxOutputTokens: 800,
    fallbackWindow: 32_000,
  },
  maxBlockChars: 4_000,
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
    retrieve: { ...base.retrieve, recent: 2, moment: 2, neighbours: 3 },
    needsSelection: true,
  },
  /**
   * Explain this (CONV-47): what a word or phrase means where it stands. Its paragraph and those beside it
   * come first, then where it was first and best spoken of, and anyone it names. An explanation is quick and
   * asked for often, so it is a quarter of the usual size, and earlier ones say nothing about this one.
   */
  explain: {
    ...base,
    id: "explain",
    layers: { ...base.layers, history: false },
    floors: { persona: 500, samples: 0, page: 0, passages: 1500, history: 0, perBook: 0 },
    retrieve: { vector: 8, lexical: 8, recent: 0, moment: 0, neighbours: 2, uses: 4, facts: 6, recaps: 1 },
    budget: { ...base.budget, usual: 4_000, whole: 4_000 },
    needsSelection: true,
    term: true,
  },
} satisfies Record<string, Recipe>;

export type RecipeId = keyof typeof recipes;

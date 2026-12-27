// SPDX-License-Identifier: AGPL-3.0-only
// The passage that answers a question reaches the model (BND-35, BND-37), on real books and with no model call:
// `pnpm evals retrieval` prints the misses. The floors sit just under what was measured when they were set, so a
// change that loses passages fails here; raise them with a change that finds more.
import { describe, expect, it } from "vitest";
import { recipes } from "@lore/server/src/context/recipes.ts";
import { measureRetrieval, scores, type RetrievalResult, summariseRetrieval } from "./retrieval.ts";

/** Fewest found of each kind, for the questions settings were chosen on, those held back, and another book's. */
type Floors = Record<RetrievalResult["group"], Record<RetrievalResult["set"], number>>;
async function check(usual: number, floors: Floors): Promise<void> {
  const recipe = { ...recipes.chat, budget: { ...recipes.chat.budget, whole: 0, usual } };
  const results = await measureRetrieval({ recipe });
  const report = summariseRetrieval(results);
  for (const s of scores(results))
    expect(s.found, `${s.group}, ${s.set}\n${report}`).toBeGreaterThanOrEqual(floors[s.group][s.set]);
}

describe("answering passages reach the model", { tags: ["deterministic"], timeout: 120_000 }, () => {
  it("at the usual size", async () => {
    await check(recipes.chat.budget.usual, {
      direct: { tuned: 46, held: 25, fresh: 9 },
      "follow-up": { tuned: 6, held: 14, fresh: 12 },
      "new subject": { tuned: 46, held: 26, fresh: 9 },
    });
  });

  // A small model or a small budget gets less, and a change of subject must not lose to what came before.
  it("at half of it", async () => {
    await check(8_000, {
      direct: { tuned: 44, held: 24, fresh: 8 },
      "follow-up": { tuned: 4, held: 13, fresh: 12 },
      "new subject": { tuned: 43, held: 22, fresh: 8 },
    });
  });
});

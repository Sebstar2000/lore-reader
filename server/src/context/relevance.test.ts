// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { BookWords } from "./relevance.ts";

describe("the words kept of a book", { tags: ["unit"] }, () => {
  it("goes when the book does, and never grows past its limit", () => {
    const w = new BookWords(100);
    expect([...w.of("a", "the lantern burned")]).toContain("lante");
    expect(w.of("a", "the lantern burned")).toBe(w.of("a", "the lantern burned"));
    w.of("b", "x".repeat(60));
    expect(w.size).toEqual({ books: 2, chars: 78 });
    w.forget("b");
    expect(w.size).toEqual({ books: 1, chars: 18 });
    // Full: the book added to longest ago makes room; a text over the limit on its own is not kept.
    w.of("b", "y".repeat(90));
    expect(w.size).toEqual({ books: 1, chars: 90 });
    w.of("c", "z".repeat(101));
    expect(w.size).toEqual({ books: 1, chars: 90 });
  });
});

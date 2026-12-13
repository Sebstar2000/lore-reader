// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown.ts";

describe("markdown subset (WEB-6)", { tags: ["unit"] }, () => {
  it("parses emphasis, leaving unmatched and intraword markers literal", () => {
    expect(parseInline("a *b* c")).toEqual([
      { kind: "text", text: "a " },
      { kind: "em", children: [{ kind: "text", text: "b" }] },
      { kind: "text", text: " c" },
    ]);
    expect(parseInline("2 * 3 * 4")).toEqual([{ kind: "text", text: "2 * 3 * 4" }]);
    expect(parseInline("snake_case_name")).toEqual([{ kind: "text", text: "snake_case_name" }]);
    expect(parseInline("**bold *and em***")[0]).toMatchObject({ kind: "strong" });
  });

  it("splits paragraphs, lists and quotes, and joins wrapped lines", () => {
    expect(parseMarkdown("one\ntwo\n\nthree").map((b) => b.kind)).toEqual(["paragraph", "paragraph"]);
    expect(parseMarkdown("one\ntwo")[0]).toEqual({ kind: "paragraph", children: [{ kind: "text", text: "one two" }] });
    expect(parseMarkdown("- a\n- b\n\n1) c")).toMatchObject([
      { kind: "list", ordered: false, items: [[{ text: "a" }], [{ text: "b" }]] },
      { kind: "list", ordered: true },
    ]);
    expect(parseMarkdown("> > > > deep")).toMatchObject([{ kind: "quote" }]);
  });

  it("never throws on odd input", () => {
    for (const s of ["", "\n\n", "*", "**", "> ", "- ", "_*_*", "\r\n> x\r\n"])
      expect(() => parseMarkdown(s)).not.toThrow();
    // Random strings of the syntax characters always finish.
    let seed = 7;
    const next = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    const alphabet = "*_>-1.) a\n";
    for (let n = 0; n < 500; n++) {
      const s = Array.from({ length: next() % 40 }, () => alphabet[next() % alphabet.length]).join("");
      expect(() => parseMarkdown(s)).not.toThrow();
    }
  });
});

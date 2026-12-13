// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.resolve(import.meta.dirname, "../../../fixtures/synthetic/synthetic-story");
const story = readFileSync(path.join(dir, "the-lamplighter-of-vessmoor.txt"), "utf8");
const gold: unknown = JSON.parse(readFileSync(path.join(dir, "gold.json"), "utf8"));

function anchors(node: unknown, out: { exact: string; chapter?: string }[] = []) {
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (typeof o.exact === "string")
      out.push({ exact: o.exact, ...(typeof o.chapter === "string" ? { chapter: o.chapter } : {}) });
    Object.values(o).forEach((v) => anchors(v, out));
  }
  return out;
}

/** The text of a chapter, by its roman numeral heading ("I. THE HARBOUR OFFICE"). */
function chapter(numeral: string): string {
  const parts = story.split(/\n(?=(?:[IVX]+\. [A-Z ]+|NOTES)\n)/);
  const found = parts.find((p) => p.startsWith(`${numeral}. `));
  if (!found) throw new Error(`no chapter ${numeral}`);
  return found;
}

describe("synthetic story gold annotations", { tags: ["unit", "deterministic"] }, () => {
  it("anchors every annotation in the chapter it names", () => {
    const list = anchors(gold);
    expect(list.length).toBeGreaterThan(15);
    for (const a of list) {
      expect(story, a.exact).toContain(a.exact);
      if (a.chapter) expect(chapter(a.chapter), `${a.chapter}: ${a.exact}`).toContain(a.exact);
    }
  });

  it("keeps the late alias and the reveal out of the text before their chapters", () => {
    const before = story.slice(0, story.indexOf("VI. THE NAME IN THE OLD BOOK"));
    expect(before).not.toContain("Callow");
    const beforeReveal = story.slice(0, story.indexOf("VII. THE GREY FACTOR"));
    expect(beforeReveal).not.toMatch(/Orrow[^.]*Grey Factor|Grey Factor[^.]*Orrow/);
  });
});

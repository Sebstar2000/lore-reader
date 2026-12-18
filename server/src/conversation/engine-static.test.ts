// SPDX-License-Identifier: AGPL-3.0-only
// CONV-I6: the conversation engine has no genre, profile, book or character branches; voices come from
// facet declarations and the bounded data layer, persona text from templates.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const genreWords =
  /\b(fiction|narrative|novel|philosophy|poetry|poetics|essays?|biography|lives|drama|script|scripture|case|stoic|jekyll|hyde|meditations)\b/i;

describe("conversation engine (CONV-I6)", { tags: ["unit", "repo"] }, () => {
  it("compares against no genre, book or character names in code", () => {
    const dir = import.meta.dirname;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts") && !x.endsWith(".test.ts"))) {
      const lines = readFileSync(path.join(dir, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        // Comments may name areas of the spec; code may not branch on them.
        const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        const literals = [...code.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!);
        for (const s of literals) expect(genreWords.test(s), `${f}:${i + 1} ${line.trim()}`).toBe(false);
      });
    }
  });
});

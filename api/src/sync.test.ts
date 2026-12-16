// SPDX-License-Identifier: MPL-2.0
// The shared merge vectors (sync-and-offline §7.1): every client engine must produce these patches.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyPatch, type Body, diff, type MergeStrategy, rebase, setMerge } from "./sync.ts";

interface Vector {
  name: string;
  strategies: Record<string, MergeStrategy>;
  base: Body;
  working: Body;
  server: Body;
  patch: { set: Body; clear: string[] };
}

const vectors = (
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../sync/merge-vectors.json"), "utf8")) as {
    vectors: Vector[];
  }
).vectors;

describe("sync merge vectors", { tags: ["unit", "deterministic"] }, () => {
  for (const v of vectors) {
    it(v.name, () => {
      expect(rebase({ base: v.base, working: v.working }, v.server, v.strategies)).toEqual(v.patch);
    });
  }

  it("diff names only what changed, and clears what was removed", () => {
    expect(diff({ a: 1, b: 2, c: 3 }, { a: 1, b: 5 })).toEqual({ set: { b: 5 }, clear: ["c"] });
  });

  it("applyPatch sets and clears", () => {
    expect(applyPatch({ a: 1, b: 2 }, { set: { a: 3 }, clear: ["b"] })).toEqual({ a: 3 });
  });

  it("setMerge keeps the server's order and appends adds", () => {
    expect(setMerge(["x"], ["x", "y"], ["z", "x"])).toEqual(["z", "x", "y"]);
  });
});

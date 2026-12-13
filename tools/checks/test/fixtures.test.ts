// SPDX-License-Identifier: AGPL-3.0-only
// The committed fixture books are complete, self-consistent exploded EPUBs (QA-9, QA-10).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FixtureManifest } from "../hygiene.ts";
import { repoRoot } from "../lib.ts";

const manifest = JSON.parse(readFileSync(path.join(repoRoot, "fixtures/manifest.json"), "utf8")) as FixtureManifest;

// QA-10: the Release 1 fixture set.
const REQUIRED = [
  "stevenson-jekyll-hyde",
  "meditations-long",
  "epictetus-long-discourses",
  "epictetus-long-short-works",
  "baum-oz-1",
  "baum-oz-2",
  "bacon-essays",
  "rossetti-goblin-market",
  "wilde-earnest",
];

describe("fixture books", { tags: ["repo", "deterministic"] }, () => {
  it("include the whole QA-10 set", () => {
    expect(manifest.books.map((b) => b.id).sort()).toEqual([...REQUIRED].sort());
  });

  for (const book of manifest.books) {
    it(`${book.id} is a complete EPUB with no dangling references`, () => {
      const root = path.join(repoRoot, "fixtures/books", book.id, "epub");
      expect(readFileSync(path.join(root, "mimetype"), "utf8").trim()).toBe("application/epub+zip");
      const container = readFileSync(path.join(root, "META-INF/container.xml"), "utf8");
      const opfRel = /full-path="([^"]+)"/.exec(container)?.[1];
      expect(opfRel).toBeDefined();
      const opfPath = path.join(root, opfRel!);
      const opf = readFileSync(opfPath, "utf8");
      expect(opf).toContain(`urn:lore-fixture:${book.id}`);
      const items = new Map(
        [...opf.matchAll(/<item\b[^>]*\bid="([^"]+)"[^>]*\bhref="([^"]+)"/g)].map((m) => [m[1]!, m[2]!]),
      );
      for (const m of opf.matchAll(/<item\b[^>]*\bhref="([^"]+)"[^>]*\bid="([^"]+)"/g)) items.set(m[2]!, m[1]!);
      const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => m[1]!);
      expect(spine.length).toBeGreaterThan(0);
      for (const idref of spine) expect(items.has(idref), idref).toBe(true);
      for (const href of items.values())
        expect(existsSync(path.join(path.dirname(opfPath), decodeURIComponent(href))), href).toBe(true);
    });
  }
});

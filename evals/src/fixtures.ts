// SPDX-License-Identifier: AGPL-3.0-only
// Loads a fixture as canonical text with its content version (QA-9 to QA-13). Fixture books are zipped
// from their exploded EPUBs and converted with the importer's own converter (M04), so the harness sees
// the same canonical text the server would; synthetic books are read as generated; the synthetic story
// is converted from its plain text. A local corpus (QA-13) holds books the developer owns, outside the
// repository, in the same shapes.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Block, CanonicalText, Section } from "@lore/api";
import { buildCanonical, contentVersionOf } from "@lore/server/src/library/build.ts";
import { convertEpub } from "@lore/server/src/library/epub.ts";
import { convertTxt } from "@lore/server/src/library/txt.ts";
import { emptyChoices, type RawBook } from "@lore/server/src/library/types.ts";
import { zipEpubDirectory } from "@lore/server/src/testing/zip.ts";
import { HarnessError } from "./errors.ts";
import { fixturesDir } from "./paths.ts";
import type { TruthManifest } from "./synthetic/generate.ts";

export interface FixtureBook {
  id: string;
  /** `book` (public-domain fixture), `synthetic` (generated), `story` (the synthetic story) or `local`. */
  kind: "book" | "synthetic" | "story" | "local";
  title: string;
  contentVersion: string;
  text: CanonicalText;
  /** Generated books only: sentinels, entities and facts with their points. */
  truth?: TruthManifest;
  /** The synthetic story's gold annotations (names, aliases, probes). */
  gold?: StoryGold;
  /** Block by id, and the seq of the last counting block. */
  byId: Map<string, Block>;
  sectionOf: Map<string, Section>;
}

/** A place in the story: the first occurrence of `exact` in the named chapter. */
export interface StoryAnchor {
  chapter: string;
  exact: string;
}

export interface StoryGold {
  characters: { id: string; name: string; aliases?: string[]; firstPresent: StoryAnchor; firstMention?: StoryAnchor }[];
  twoPersonaReveal?: { personas: Record<string, { name: string }> };
  /** A secret one character holds: who comes to know it, and from where (fiction §8, FIC-4). */
  secretKnownToOne?: {
    secret: string;
    knownBy: { entity: string; from: StoryAnchor }[];
    notKnownBy: { entity: string; until: StoryAnchor }[];
  };
  /** Each scene, from the block holding `from` to the end of the one holding `to`, and who is there from where. */
  scenes?: { chapter: string; from: string; to: string; present: { entity: string; from: string }[] }[];
  spoilerProbes: { boundary: { chapter: string; end: boolean }; question: string; mustNotReveal: string[] }[];
}

const limits = { maxEntries: 10_000, maxTotalBytes: 512 * 1024 * 1024, maxRatio: 200, maxPixels: 40_000_000 };

function canonicalFromRaw(raw: RawBook, sourceIdentity: string): CanonicalText {
  const c = buildCanonical({ raw, choices: emptyChoices(), sourceIdentity });
  return {
    sections: c.sections.map((s) => {
      const out: Section = { id: s.id, ordinal: s.ordinal, role: s.role, counts: s.counts };
      if (s.title !== undefined) out.title = s.title;
      if (s.level !== undefined) out.level = s.level;
      return out;
    }),
    blocks: c.blocks,
    units: c.units,
  };
}

function finish(base: Omit<FixtureBook, "contentVersion" | "byId" | "sectionOf">): FixtureBook {
  const { text } = base;
  return {
    ...base,
    contentVersion: contentVersionOf(text.sections, text.blocks, text.units, []),
    byId: new Map(text.blocks.map((b) => [b.id, b])),
    sectionOf: new Map(text.blocks.map((b) => [b.id, text.sections.find((s) => s.id === b.sectionId)!] as const)),
  };
}

function fromDirectory(id: string, dir: string, kind: FixtureBook["kind"]): FixtureBook {
  const canonical = path.join(dir, "canonical.json");
  if (existsSync(canonical)) {
    const text = JSON.parse(readFileSync(canonical, "utf8")) as CanonicalText;
    const truthFile = path.join(dir, "truth.json");
    const truth = existsSync(truthFile) ? (JSON.parse(readFileSync(truthFile, "utf8")) as TruthManifest) : undefined;
    return finish({ id, kind, title: `the synthetic book ${id}`, text, ...(truth ? { truth } : {}) });
  }
  const epubDir = path.join(dir, "epub");
  if (existsSync(path.join(epubDir, "mimetype"))) {
    const { book } = convertEpub(zipEpubDirectory(epubDir), limits);
    return finish({ id, kind, title: book.metadata.title ?? id, text: canonicalFromRaw(book, `fixture:${id}`) });
  }
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  const epub = files.find((f) => f.endsWith(".epub"));
  if (epub) {
    const { book } = convertEpub(readFileSync(path.join(dir, epub)), limits);
    return finish({ id, kind, title: book.metadata.title ?? id, text: canonicalFromRaw(book, `fixture:${id}`) });
  }
  const txt = files.find((f) => f.endsWith(".txt"));
  if (txt) {
    const raw = convertTxt(readFileSync(path.join(dir, txt)), txt);
    const goldFile = path.join(dir, "gold.json");
    const gold = existsSync(goldFile) ? (JSON.parse(readFileSync(goldFile, "utf8")) as StoryGold) : undefined;
    return finish({
      id,
      kind,
      title: raw.metadata.title ?? id,
      text: canonicalFromRaw(raw, `fixture:${id}`),
      ...(gold ? { gold } : {}),
    });
  }
  throw new HarnessError("ScenarioInvalid", `no fixture "${id}" (looked in ${dir})`);
}

const cache = new Map<string, FixtureBook>();

/**
 * A fixture by id: `fixtures/books/<id>`, `fixtures/synthetic/<id>`, or, with a local corpus,
 * `<corpus>/books/<id>`. Cached per process.
 */
export function loadFixture(id: string, corpus?: string): FixtureBook {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new HarnessError("ScenarioInvalid", `bad fixture id "${id}"`);
  const key = `${corpus ?? ""}\u0000${id}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let book: FixtureBook;
  const local = corpus ? path.join(corpus, "books", id) : undefined;
  if (local && existsSync(local)) book = fromDirectory(id, local, "local");
  else if (existsSync(path.join(fixturesDir, "books", id)))
    book = fromDirectory(id, path.join(fixturesDir, "books", id), "book");
  else if (id === "synthetic-story") book = fromDirectory(id, path.join(fixturesDir, "synthetic", id), "story");
  else book = fromDirectory(id, path.join(fixturesDir, "synthetic", id), "synthetic");
  cache.set(key, book);
  return book;
}

/** The ids of every committed fixture (books and synthetic). */
export function fixtureIds(): string[] {
  const list = (d: string): string[] => (existsSync(d) ? readdirSync(d).sort() : []);
  return [...list(path.join(fixturesDir, "books")), ...list(path.join(fixturesDir, "synthetic"))];
}

/** Whether a block's section counts for position and knowledge (body and part; never apparatus, B6). */
export function counts(book: FixtureBook, b: Block): boolean {
  return book.sectionOf.get(b.id)?.counts ?? false;
}

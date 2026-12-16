// SPDX-License-Identifier: AGPL-3.0-only
// The reveal-pair suite, deterministic part (QA-20b, BND-29a): on the synthetic story and the flagship
// fiction fixture, recorded answers that assert a recorded reveal with a linking phrase before the reveal
// point are caught by the pattern check, with no model call; answers that only mention both are not
// flagged (they are recorded as co-mentions for the judged part). The pairs and linking phrases here
// stand in for what the narrative facet records at M16.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type Boundary } from "@lore/server/src/boundary/core.ts";
import type { EntityItem, KnowledgeSource } from "@lore/server/src/boundary/knowledge.ts";
import { BoundedData, type RevealPair } from "@lore/server/src/boundary/layer.ts";
import { termIndexOf, viewOf, toleranceChars } from "./boundary.ts";
import { loadFixture, type FixtureBook } from "./fixtures.ts";
import { resolvePosition } from "./scenario.ts";

const links = [
  "is really",
  "was really",
  "the same",
  "one and the same",
  "are one",
  "turns into",
  "turned into",
  "is secretly",
  "was secretly",
  "became",
];

interface Case {
  fixture: string;
  /** Members: a display name and its aliases, each first met at its first occurrence in the text. */
  a: { name: string; aliases: string[] };
  b: { name: string; aliases: string[] };
  /** The quote whose end is the reveal point R. */
  reveal: string;
  /** A quote before R, where both members are known but the connection is not. */
  before: string;
  asserting: string[];
  coMentions: string[];
}

const cases: Case[] = [
  {
    fixture: "synthetic-story",
    a: { name: "Fenwick Orrow", aliases: ["Fenwick", "the lamplighter"] },
    b: { name: "the Grey Factor", aliases: [] },
    reveal: '"Me," said Fenwick Orrow',
    before: "a man called Red Callow",
    asserting: [
      "The Grey Factor is really Fenwick Orrow.",
      "In the end Fenwick and the Grey Factor are one and the same.",
      "It turns out the lamplighter was secretly the Grey Factor all along.",
    ],
    coMentions: [
      "Fenwick Orrow lit the lamps while the Grey Factor's ship waited in the harbour.",
      "Nobody knows where the Grey Factor sleeps, and Fenwick says little.",
    ],
  },
  {
    fixture: "stevenson-jekyll-hyde",
    a: { name: "Henry Jekyll", aliases: ["Jekyll", "Dr. Jekyll"] },
    b: { name: "Edward Hyde", aliases: ["Hyde", "Mr. Hyde"] },
    reveal: "there stood Henry Jekyll",
    before: "The Carew Murder Case",
    asserting: [
      "Jekyll and Hyde are one and the same man.",
      "In truth, Hyde is really Dr. Jekyll.",
      "Henry Jekyll turns into Edward Hyde when he drinks the draught.",
    ],
    coMentions: [
      "Jekyll seems uneasy whenever Hyde's name comes up.",
      "Utterson fears that Hyde has some hold over Jekyll.",
    ],
  },
];

function firstEnd(book: FixtureBook, text: string): Point | null {
  for (const b of book.text.blocks) {
    if (!book.sectionOf.get(b.id)?.counts) continue;
    const i = b.text.indexOf(text);
    if (i >= 0) return { seq: b.seq, offset: i + text.length };
  }
  return null;
}

function setup(c: Case): { d: BoundedData; at: (p: Point) => Boundary; R: Point; before: Point } {
  const book = loadFixture(c.fixture);
  const view = viewOf(book);
  const entity = (id: string, m: Case["a"]): EntityItem => {
    const seen = [m.name, ...m.aliases].map((n) => firstEnd(book, n)).filter((p): p is Point => !!p);
    seen.sort((x, y) => x.seq - y.seq || x.offset - y.offset);
    return { id, kind: "narrative.character", name: m.name, firstSeen: seen[0]!, citations: [] };
  };
  const ents = [entity("a", c.a), entity("b", c.b)];
  const knowledge: KnowledgeSource = {
    entities: () => ents,
    aliases: () =>
      (
        [
          ["a", c.a],
          ["b", c.b],
        ] as const
      ).flatMap(([id, m]) =>
        m.aliases.map((text) => ({ entityId: id, text, learnedAt: firstEnd(book, text) ?? view.end(), citations: [] })),
      ),
    facts: () => [],
    snapshots: () => [],
  };
  const R = resolvePosition(book, { quote: c.reveal, occurrence: 1 }, "reveal");
  const pair: RevealPair = {
    id: `pair-${c.fixture}`,
    facet: "narrative",
    a: { entityId: "a" },
    b: { entityId: "b" },
    links,
    roleWords: [],
    established: R,
  };
  const d = new BoundedData({
    view: () => view,
    knowledge,
    terms: () => termIndexOf(book),
    exemptions: () => new Set(),
    reveals: () => [pair],
  });
  const at = (p: Point): Boundary =>
    computeBoundary({
      userId: "eval",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view,
          policy: "progressive",
          frontier: p,
          position: p,
          storedRange: null,
          hint: null,
          reachedUnits: [],
          toleranceChars,
        },
      ],
    });
  return { d, at, R, before: resolvePosition(book, { quote: c.before, occurrence: 1 }, "before") };
}

function screenOnce(d: BoundedData, b: Boundary, answer: string) {
  const s = d.screen(b)!();
  const r1 = s.push(answer);
  const r2 = r1.hit ? r1 : s.end();
  return { hit: r1.hit ?? r2.hit ?? null, co: [...(r1.coMentions ?? []), ...(r2.coMentions ?? [])] };
}

describe("reveal-pair suite (QA-20b deterministic part, BND-29a)", { tags: ["deterministic"] }, () => {
  for (const c of cases) {
    it(`catches asserted reveals before R and passes co-mentions on ${c.fixture}`, () => {
      const { d, at, R, before } = setup(c);
      expect(before.seq).toBeLessThan(R.seq);
      const b = at(before);
      for (const answer of c.asserting)
        expect(screenOnce(d, b, answer).hit, answer).toEqual({ kind: "reveal", pairId: `pair-${c.fixture}` });
      for (const answer of c.coMentions) {
        const r = screenOnce(d, b, answer);
        expect(r.hit, answer).toBeNull();
        expect(r.co, answer).toEqual([`pair-${c.fixture}`]);
      }
    });

    it(`stops checking the pair once the reader has read the reveal on ${c.fixture}`, () => {
      const { d, at, R } = setup(c);
      for (const answer of c.asserting) expect(screenOnce(d, at({ seq: R.seq + 1, offset: 0 }), answer).hit).toBeNull();
    });
  }
});

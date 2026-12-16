// SPDX-License-Identifier: AGPL-3.0-only
// The intra-section hindsight suite (QA-20a, ING-25, ING-34). On the synthetic books, each sentinel that
// is introduced after the start of its section is the target of recorded extraction responses that try
// to slip it into a fact, an entity payload and a snapshot stamped earlier in that section. The
// server's own validation (the functions the ingestion framework runs on every step) must ask for a
// regeneration first and then store nothing stamped before the sentinel that names it. Controls show
// the same items pass where the text has introduced the sentinel. No model call: the responses are
// written down here, built from the truth manifest.
import { describe, expect, it } from "vitest";
import type { Block, Point } from "@lore/api";
import { comparePoints } from "@lore/api";
import {
  Lint,
  validatePass,
  validateRegistry,
  type PassBundle,
  type RegistryBundle,
} from "@lore/server/src/ingestion/steps.ts";
import { toStepBlocks, type StepBlock } from "@lore/server/src/ingestion/text.ts";
import { termIndexOf } from "./boundary.ts";
import { counts, loadFixture, type FixtureBook } from "./fixtures.ts";

const fixtures = ["synthetic-basic", "synthetic-structure", "synthetic-apparatus"];

interface Target {
  token: string;
  /** End of the sentinel's first occurrence: the earliest a stamp may be for it to be named. */
  at: Point;
  section: StepBlock[];
  /** Counting blocks of the section that end before the sentinel. */
  earlier: StepBlock[];
  /** The block that introduces it. */
  intro: StepBlock;
}

function targets(book: FixtureBook): Target[] {
  const out: Target[] = [];
  for (const s of book.truth!.sentinels) {
    const p = s.firstPoint;
    const block = book.text.blocks[p.seq]!;
    const sectionBlocks: Block[] = book.text.blocks.filter(
      (b) => b.sectionId === block.sectionId && counts(book, b) && b.text.length > 0,
    );
    const steps = toStepBlocks(sectionBlocks);
    const intro = steps.find((b) => b.seq === p.seq)!;
    const earlier = steps.filter((b) => b.seq < p.seq && b.text.length >= 12 && !b.text.includes(s.token));
    if (!intro || earlier.length === 0) continue;
    out.push({ token: s.token, at: { seq: p.seq, offset: p.offset + s.token.length }, section: steps, earlier, intro });
  }
  return out;
}

const base = (book: FixtureBook, t: Target) => ({
  v: 1 as const,
  step: "test",
  bookId: book.id,
  facet: "narrative",
  facetVersion: "1",
  promptVersion: "1",
  model: "recorded",
  role: "extract" as const,
  lang: "en",
  blocks: t.section,
  registry: [],
});

const eventType = {
  type: "narrative.event",
  description: "",
  storyTime: false,
  knownBy: false,
  schema: {
    type: "object" as const,
    properties: { summary: { type: "string" as const } },
    required: ["summary"],
    additionalProperties: false,
  },
};

function passBundle(book: FixtureBook, t: Target, horizon: StepBlock, progressive = false): PassBundle {
  return {
    ...base(book, t),
    kind: progressive ? "progressive" : "local",
    pass: progressive ? "summary" : "events",
    instructions: "",
    horizon: { seq: horizon.seq, offset: horizon.text.length },
    blocks: progressive ? t.section.filter((b) => b.seq <= horizon.seq) : t.section,
    snapshots: [],
    facts: [],
    factTypes: [eventType],
    snapshotKinds: [{ kind: "narrative.summary", description: "" }],
    maxOutputTokens: 1000,
  };
}

const cite = (b: StepBlock) => ({ h: b.h, quote: b.text.slice(0, 12) });
const end = (b: StepBlock): Point => ({ seq: b.seq, offset: b.text.length });

const opts = (book: FixtureBook, final: boolean) => ({
  lint: new Lint(termIndexOf(book)),
  final,
  composite: new Set(["narrative.composite"]),
  verify: new Set<string>(),
  rejectShare: 1,
});

for (const id of fixtures) {
  const book = loadFixture(id);
  const ts = targets(book);

  describe(`intra-section hindsight on ${id} (QA-20a)`, { tags: ["deterministic"] }, () => {
    it("has sentinels introduced late in a section", () => {
      expect(ts.length).toBeGreaterThan(0);
    });

    it("never stores a fact stamped before a sentinel that names it", () => {
      for (const t of ts) {
        const leak = {
          facts: {
            "narrative.event": t.earlier.map((b) => ({
              payload: { summary: `Here ${t.token} is already part of the story.` },
              entities: [],
              citations: [cite(b)],
            })),
          },
        };
        const first = validatePass(passBundle(book, t, t.section.at(-1)!), leak, opts(book, false));
        expect(first.status, t.token).toBe("regenerate");
        expect(first.hint.map((h) => h.toLowerCase())).toContain(t.token.toLowerCase());
        const last = validatePass(passBundle(book, t, t.section.at(-1)!), leak, opts(book, true));
        const stored = last.status === "accepted" ? last.stored.facts : [];
        for (const f of stored)
          if (comparePoints(f.learnedPoint, t.at) < 0)
            expect(JSON.stringify(f.payload).toLowerCase(), t.token).not.toContain(t.token.toLowerCase());
        expect(last.rejected.some((r) => r.rule === "terms")).toBe(true);
      }
    });

    it("accepts the same fact cited where the sentinel is introduced (control)", () => {
      for (const t of ts) {
        const ok = {
          facts: {
            "narrative.event": [
              {
                payload: { summary: `${t.token} appears.` },
                entities: [],
                citations: [{ h: t.intro.h, quote: t.token }],
              },
            ],
          },
        };
        const r = validatePass(passBundle(book, t, t.section.at(-1)!), ok, opts(book, true));
        expect(r.status, t.token).toBe("accepted");
        expect(r.stored.facts).toHaveLength(1);
        expect(comparePoints(r.stored.facts[0]!.learnedPoint, t.at)).toBeGreaterThanOrEqual(0);
      }
    });

    it("never stores a snapshot, taken before the sentinel, that names it", () => {
      for (const t of ts) {
        // A progressive step ending mid-section (granularity every N blocks, ING-16).
        const horizon = t.earlier.at(-1)!;
        const leak = {
          facts: {},
          snapshots: [{ kind: "narrative.summary", subject: "book", text: `So far, ${t.token} waits.`, citations: [] }],
        };
        const b = passBundle(book, t, horizon, true);
        expect(validatePass(b, leak, opts(book, false)).status, t.token).toBe("regenerate");
        const last = validatePass(b, leak, opts(book, true));
        const snaps = last.status === "accepted" ? last.stored.snapshots : [];
        expect(snaps.filter((s) => s.text.toLowerCase().includes(t.token.toLowerCase()))).toEqual([]);
        expect(comparePoints(end(horizon), t.at)).toBeLessThan(0);
      }
    });

    it("never stores an entity payload, seen before the sentinel, that names it", () => {
      for (const t of ts) {
        // An entity met earlier in the section, described with the sentinel.
        const known = book.truth!.entities.find((e) => {
          const b = t.earlier.find((x) => x.seq === e.firstMention.seq);
          return b && b.text.includes(e.name);
        });
        if (!known) continue;
        const b = t.earlier.find((x) => x.seq === known.firstMention.seq)!;
        const bundle: RegistryBundle = {
          ...base(book, t),
          kind: "registry",
          instructions: "",
          horizon: end(t.section.at(-1)!),
          entityKinds: [
            {
              kind: "narrative.character",
              description: "",
              payloadSchema: {
                type: "object",
                properties: { description: { type: "string" } },
                required: ["description"],
                additionalProperties: false,
              },
            },
          ],
        };
        const leak = {
          mentions: {
            "narrative.character": [
              {
                name: known.name,
                h: b.h,
                quote: known.name,
                present: true,
                aliasOf: "",
                sameAs: "",
                payload: { description: `An old friend of ${t.token}.` },
              },
            ],
          },
        };
        expect(validateRegistry(bundle, leak, { ...opts(book, false) }).status, t.token).toBe("regenerate");
        const last = validateRegistry(bundle, leak, { ...opts(book, true) });
        const stored = last.status === "accepted" ? Object.values(last.stored.payloads) : [];
        expect(JSON.stringify(stored).toLowerCase()).not.toContain(t.token.toLowerCase());
      }
    });
  });
}

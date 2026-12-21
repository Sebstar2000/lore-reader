// SPDX-License-Identifier: AGPL-3.0-only
// The narrative facet's snapshots through the real validator and registry (M17, FIC-3): a snapshot is
// kept only about the subject its kind is for, and never about an entity the text has not reached by the
// step's end. No database, no model.
import { describe, expect, it } from "vitest";
import { FacetRegistry, type FacetModule } from "../ingestion/registry.ts";
import { Lint, validatePass, type PassBundle } from "../ingestion/steps.ts";
import type { StepBlock } from "../ingestion/text.ts";
import { narrative } from "./narrative.ts";

const texts = ["Ilsabet Corran kept the harbour books.", "She closed the ledger at dusk."];
const blocks: StepBlock[] = texts.map((text, i) => ({
  h: `b${i + 1}`,
  blockId: `blk${i + 1}`,
  seq: i,
  type: "paragraph",
  text,
}));
const pass = narrative.passes.find((p) => p.id === "snapshots")!;

function bundle(): PassBundle {
  return {
    v: 1,
    step: "prog:snapshots:0",
    kind: "progressive",
    bookId: "bk1",
    facet: "narrative",
    facetVersion: narrative.version,
    promptVersion: pass.promptVersion,
    model: "m",
    role: "extract",
    horizon: { seq: 1, offset: texts[1]!.length },
    lang: "en",
    pass: pass.id,
    instructions: "",
    blocks,
    registry: [
      {
        h: "e1",
        id: "ent_a",
        kind: "narrative.character",
        name: "Ilsabet Corran",
        aliases: [],
        firstSeen: { seq: 0, offset: 14 },
      },
      {
        h: "e2",
        id: "ent_b",
        kind: "narrative.place",
        name: "Vessmoor",
        aliases: [],
        firstSeen: { seq: 0, offset: 5 },
      },
      // Known to the run, but first seen after this step (a later step's registry entry).
      {
        h: "e3",
        id: "ent_c",
        kind: "narrative.character",
        name: "Dorran",
        aliases: [],
        firstSeen: { seq: 9, offset: 6 },
      },
    ],
    snapshots: [],
    facts: [],
    factTypes: [],
    snapshotKinds: (pass.snapshots ?? []).map((k) => {
      const d = narrative.snapshotKinds!.find((x) => x.kind === k)!;
      return { kind: k, description: d.description, ...(d.subjects ? { subjects: d.subjects } : {}) };
    }),
    maxOutputTokens: 1000,
  };
}

const opts = {
  lint: new Lint([]),
  final: true,
  composite: new Set<string>(),
  verify: new Set<string>(),
  rejectShare: 0.99,
  factRefs: new Map(),
};

const snap = (kind: string, subject: string) => ({
  kind,
  subject,
  text: "Ilsabet Corran keeps the books.",
  citations: [{ h: "b1", quote: "Ilsabet Corran" }],
});

type Out = {
  stored: { snapshots: { kind: string; subjectId: string }[] };
  rejected: { rule: string; detail: string }[];
};

describe("narrative snapshot subjects (M17, FIC-3)", { tags: ["unit"] }, () => {
  it("keeps a recap about the book and a dossier and state about a character met by the step's end", () => {
    const r = validatePass(
      bundle(),
      {
        facts: {},
        snapshots: [
          snap("narrative.recap", "book"),
          snap("narrative.dossier", "e1"),
          snap("narrative.character-state", "e1"),
        ],
      },
      opts,
    ) as unknown as Out;
    expect(r.rejected).toEqual([]);
    expect(r.stored.snapshots.map((x) => `${x.kind} ${x.subjectId}`)).toEqual([
      "narrative.recap book",
      "narrative.dossier ent_a",
      "narrative.character-state ent_a",
    ]);
  });

  it("rejects a subject the kind is not about, and an entity first seen after the step", () => {
    const r = validatePass(
      bundle(),
      {
        facts: {},
        snapshots: [
          snap("narrative.recap", "e1"),
          snap("narrative.dossier", "book"),
          snap("narrative.dossier", "e2"),
          snap("narrative.character-state", "e3"),
          snap("narrative.dossier", "e9"),
        ],
      },
      opts,
    ) as unknown as Out;
    expect(r.stored.snapshots).toEqual([]);
    expect(r.rejected.map((x) => x.detail)).toEqual([
      "narrative.recap is not about e1",
      "narrative.dossier is not about book",
      "narrative.dossier is not about e2",
      "e3 is first seen after the snapshot",
      "unknown subject e9",
    ]);
  });
});

describe("snapshot declarations (M17)", { tags: ["unit"] }, () => {
  const base = (patch: Partial<FacetModule>): FacetModule => ({ ...narrative, ...patch });
  it("refuses a kind about an undeclared entity kind, and a pass writing an undeclared kind", () => {
    expect(() =>
      new FacetRegistry().register(
        base({
          snapshotKinds: [
            { kind: "narrative.ghost-dossier", description: "d", subjects: { entityKinds: ["narrative.ghost"] } },
          ],
        }),
      ),
    ).toThrow(/undeclared entity kind narrative\.ghost/);
    expect(() =>
      new FacetRegistry().register(
        base({
          passes: narrative.passes.map((p) => (p.id === "snapshots" ? { ...p, snapshots: ["narrative.nothing"] } : p)),
        }),
      ),
    ).toThrow(/undeclared snapshot kind narrative\.nothing/);
  });
  it("gives the book voice the recap about the book and the dossier for named characters, never the state", () => {
    const r = new FacetRegistry();
    r.register(narrative);
    expect(r.bookVoiceSnapshots()).toEqual({ book: ["narrative.recap"], named: ["narrative.dossier"] });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Screened release (conversation §6.4): citations (G1), quotations (G2), future terms (B11) and outside
// knowledge (G3), fed whole and one character at a time.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import { BoundedData } from "../boundary/layer.ts";
import { buildTermIndex } from "../boundary/terms.ts";
import { tinyView } from "../boundary/testing.ts";
import type { CitationEntry } from "../context/assemble.ts";
import { Release, type ReleaseEvent, type ReleaseHit } from "./release.ts";

const P = (seq: number, offset = 0): Point => ({ seq, offset });
const view = tinyView([
  {
    title: "One",
    paras: [
      "The town woke slowly under rain and the river rose.",
      "Kelmora came down from the hills with a lantern.",
      "She asked the boatmen about the ferry and the river crossing.",
    ],
  },
  { title: "Two", paras: ["Then Morvane rowed across at dusk.", "Nobody saw the ferryman's face that night."] },
]);
const terms = buildTermIndex(view, [{ term: "Morvane", kind: "name", source: "m", entityId: "m" }]);
const bounded = new BoundedData({
  view: () => view,
  knowledge: { entities: () => [], aliases: () => [], facts: () => [], snapshots: () => [] },
  terms: () => terms,
  exemptions: () => new Set(),
  reveals: () => [],
});
const b: Boundary = computeBoundary({
  userId: "u",
  mode: "follow",
  now: new Date(0),
  scope: "book",
  members: [
    {
      view,
      policy: "progressive",
      frontier: view.blockEnd(2),
      position: view.blockEnd(2),
      storedRange: null,
      hint: null,
      reachedUnits: [],
      toleranceChars: 0,
    },
  ],
});
const map: CitationEntry[] = [
  {
    handle: 1,
    bookId: "book-1",
    contentVersion: "cv-1",
    start: P(1),
    end: view.blockEnd(1),
    kind: "block",
    ids: [],
    text: "",
  },
  {
    handle: 2,
    bookId: "book-1",
    contentVersion: "cv-1",
    start: P(2),
    end: view.blockEnd(2),
    kind: "block",
    ids: [],
    text: "",
  },
];

function run(
  chunks: string[],
  outsideAllowed = false,
  citationMap = map,
): { text: string; events: ReleaseEvent[]; hit: ReleaseHit | null; steps: string[] } {
  const screen = bounded.screen(b)!;
  const r = new Release({ bounded, boundary: b, citationMap, outsideAllowed, screen: screen() });
  const events: ReleaseEvent[] = [];
  // What the reader had seen after each step: released text only ever grows.
  const steps: string[] = [];
  const shown = (): string => events.map((e) => (e.type === "text" ? e.text : "")).join("");
  for (const c of chunks) {
    const s = r.push(c);
    events.push(...s.events);
    steps.push(shown());
    if (s.hit) return { text: r.released, events, hit: s.hit, steps };
  }
  const s = r.end();
  events.push(...s.events);
  steps.push(shown());
  return { text: r.released, events, hit: s.hit ?? null, steps };
}
const both = (s: string, outside = false) => [run([s], outside), run([...s], outside)];
const kinds = (e: ReleaseEvent[], t: ReleaseEvent["type"]) => e.filter((x) => x.type === t);

describe("screened release (CONV-27, §6.4)", { tags: ["unit"] }, () => {
  it("releases cited text with citation events, and drops unknown handles (G1)", () => {
    for (const r of both("Kelmora had a lantern [1]. She asked about a crossing [7].")) {
      expect(r.hit).toBeNull();
      expect(r.text).toBe("Kelmora had a lantern [1]. She asked about a crossing .");
      expect(kinds(r.events, "citation")).toHaveLength(1);
      expect(r.events).toContainEqual({ type: "check", check: { kind: "citation-dropped", handle: 7 } });
    }
  });

  it("cuts a long cited passage at a word, with an ellipsis (WEB-29)", () => {
    const cited = (text: string): string => {
      const r = run(["Kelmora had a lantern [1]."], false, [{ ...map[0]!, text }]);
      return (kinds(r.events, "citation")[0] as Extract<ReleaseEvent, { type: "citation" }>).citation.text;
    };
    const long = "lantern ".repeat(100).trim();
    expect(cited(long)).toBe(`${"lantern ".repeat(75).trim()}…`);
    expect(cited(`x${long}`)).toBe(`x${"lantern ".repeat(74).trim()}…`);
    // A passage that fits is shown as it is, and text without spaces is never cut inside a character.
    expect(cited(long.slice(0, 600))).toBe(long.slice(0, 600));
    expect(cited(`x${"\u{20000}".repeat(400)}`)).toBe(`x${"\u{20000}".repeat(299)}…`);
  });

  it("labels an exact quotation verified and relabels a changed one as paraphrase (G2)", () => {
    for (const r of both('It says "came down from the hills with a lantern" [1].')) {
      expect(r.text).toBe('It says "came down from the hills with a lantern" [1].');
      const l = kinds(r.events, "label")[0] as Extract<ReleaseEvent, { type: "label" }>;
      expect(l.label).toMatchObject({ kind: "quotation-verified", handle: 1 });
      expect(r.text.slice(l.label.from, l.label.to)).toBe('"came down from the hills with a lantern"');
    }
    for (const r of both('It says "came down from the mountains with a lantern" [1].')) {
      expect(r.text).toBe("It says came down from the mountains with a lantern [1].");
      expect(kinds(r.events, "label")[0]).toMatchObject({ label: { kind: "paraphrase" } });
      expect(r.events).toContainEqual({
        type: "check",
        check: { kind: "quote-relabelled", reason: "not-found", handle: 1 },
      });
    }
  });

  it("treats a quotation found only past the boundary as a hit (B11)", () => {
    for (const r of both('Later, "Nobody saw the ferryman\'s face" [2].')) {
      expect(r.hit).toEqual({ kind: "quote-beyond" });
      expect(r.text).not.toContain("ferryman");
    }
  });

  it("stops on a future term without releasing any of it (B11, BND-I5)", () => {
    for (const r of both("The ferry belongs to Morvane, who rows at dusk.")) {
      expect(r.hit).toMatchObject({ kind: "term" });
      expect(r.text).not.toMatch(/Morv/);
    }
  });

  it("keeps outside knowledge only when allowed, labelled and dated (G3)", () => {
    const s = 'A lantern [1]. <outside date="2026">Lanterns burned oil.</outside> Done.';
    for (const r of both(s, true)) {
      expect(r.text).toBe("A lantern [1]. Lanterns burned oil. Done.");
      const l = kinds(r.events, "label")[0] as Extract<ReleaseEvent, { type: "label" }>;
      expect(l.label).toMatchObject({ kind: "outside-knowledge", date: "2026" });
      expect(r.text.slice(l.label.from, l.label.to)).toBe("Lanterns burned oil.");
    }
    for (const r of both(s, false)) {
      expect(r.text).toBe("A lantern [1].  Done.");
      expect(r.events).toContainEqual({ type: "check", check: { kind: "outside-removed", reason: "not-allowed" } });
    }
  });

  it("relabels a quotation the stream never closed as paraphrase (CONV-46)", () => {
    for (const r of both('She said "the river rose and')) {
      expect(r.text).toBe("She said the river rose and");
      expect(kinds(r.events, "label")[0]).toMatchObject({ label: { kind: "paraphrase" } });
    }
  });

  it("holds back a citation marker until it is complete", () => {
    const screen = bounded.screen(b)!;
    const r = new Release({ bounded, boundary: b, citationMap: map, outsideAllowed: false, screen: screen() });
    const s = r.push("A lantern [");
    expect(s.events.map((e) => (e.type === "text" ? e.text : "")).join("")).not.toContain("[");
    const t = r.push("1] here.");
    expect(t.events.some((e) => e.type === "citation")).toBe(true);
  });

  it("gives the same result for every way the stream is split, and never releases held text early (BND-27, CONV-I3)", () => {
    const replies = [
      'The book says "Kelmora came down from the hills" [1]. Then [2] more.',
      'A changed "Kelmora came up from the hills" [1] quote.',
      'Before <outside date="2026">a later note</outside> after [9].',
      "They spoke of Morvane by the river.",
      'An open "quotation that never closes',
      "Mor[999]vane rowed. Mor*van*e too.",
      'It says "came down from the hills with a lantern" [2].',
      'Kelmora and the boatmen [1, 2]. "came down from the hills" [2; 1] and [1,9] then [3, x].',
    ];
    const strip = (e: ReleaseEvent[]) => e.filter((x) => x.type !== "text");
    for (const reply of replies) {
      const whole = run([reply], true);
      // Every split into two chunks, and every split into three around each pair of places.
      const splits: string[][] = [];
      for (let i = 1; i < reply.length; i++) splits.push([reply.slice(0, i), reply.slice(i)]);
      for (let i = 1; i < reply.length; i += 3)
        for (let j = i + 1; j < reply.length; j += 5)
          splits.push([reply.slice(0, i), reply.slice(i, j), reply.slice(j)]);
      for (const chunks of splits) {
        const r = run(chunks, true);
        expect(r.hit, JSON.stringify(chunks)).toEqual(whole.hit);
        expect(r.text).not.toContain("Morv");
        // At every step, what was shown is a prefix of the clean reply: nothing held back leaks early.
        for (const seen of r.steps) {
          expect(seen).not.toContain("Morv");
          if (!whole.hit) expect(whole.text.startsWith(seen), JSON.stringify(chunks)).toBe(true);
        }
        // After a hit the pipeline retracts what was released (a reset), so only clean replies must match.
        if (whole.hit) continue;
        expect(r.text, JSON.stringify(chunks)).toBe(whole.text);
        expect(strip(r.events), JSON.stringify(chunks)).toEqual(strip(whole.events));
      }
    }
  });

  it("screens what the reader sees: markup taken out can never join a future term (B11, CONV-I1)", () => {
    for (const reply of ["Then Mor[999]vane.", "Then Mor[1]vane.", "Then Mor*van*e.", "Then Mor__vane__."])
      for (const r of both(reply)) {
        expect(r.hit, reply).toMatchObject({ kind: "term" });
        expect(r.text).not.toMatch(/Mor/);
      }
  });

  it("checks every quote-like span for text past the boundary (B11, G2)", () => {
    // An unfinished quotation of future text.
    for (const r of both('He said "Nobody saw the ferryman')) expect(r.hit).toEqual({ kind: "quote-beyond" });
    // A future quotation inside allowed outside knowledge.
    for (const r of both('<outside date="2026">As written, "Nobody saw the ferryman\'s face".</outside>', true))
      expect(r.hit).toEqual({ kind: "quote-beyond" });
    // A quotation that never closes within the limit ends the attempt rather than leaking as plain text.
    const long = `A "${"word ".repeat(300)}`;
    for (const r of both(long)) {
      expect(r.hit).toEqual({ kind: "quote-overflow" });
      expect(r.text).not.toContain("word");
    }
  });

  it("never shows outside material whose markup is not exactly right, whole or one character at a time (G3)", () => {
    const ways: [string, string][] = [
      ["<outside date='2026'>LEAK</outside>", "not-allowed"],
      ["<outside date=2026>LEAK</outside>", "not-allowed"],
      ["<outside>LEAK</outside>", "not-allowed"],
      ["<Outside Date=“2026”>LEAK</OUTSIDE>", "not-allowed"],
      ["< outside date='2026' >LEAK</ outside >", "not-allowed"],
      ["<outside-knowledge year='2026'>LEAK</outside-knowledge>", "not-allowed"],
      ["<outside date='2026'>a <outside>b</outside> LEAK</outside>", "nested"],
      ["<outside date='2026' LEAK</outside>", "malformed"],
      ["<outsideKnowledge date='2026'>LEAK</outsideKnowledge>", "not-allowed"],
      ["<outside>a <outside>b</outside> c <outside>d</outside> LEAK</outside>", "nested"],
      ["<outside>a <outside>b <outside>c</outside> LEAK</outside> LEAK</outside>", "nested"],
      ["<outside date='2026' <outside>b</outside> LEAK</outside>", "malformed"],
    ];
    for (const [s, reason] of ways)
      for (const r of both(`Before ${s} after [1].`)) {
        expect(r.text, s).toBe("Before  after [1].");
        expect(r.steps.join(""), s).not.toContain("LEAK");
        expect(r.events, s).toContainEqual({ type: "check", check: { kind: "outside-removed", reason } });
      }
    for (const s of ["<outside date='2026'>LEAK", "<outside date='2026", "<outside LEAK"])
      for (const r of both(`Before ${s}`)) expect(r.text, s).toBe("Before ");
    // Inside a quotation the attempt ends: nothing of it is shown, whatever the settings.
    for (const q of [
      "“As said <outside date='2026'>LEAK</outside> here” [1]",
      '"As said <outside date="2026">LEAK</outside>" [1]',
    ])
      for (const allowed of [true, false])
        for (const r of both(`Before ${q}`, allowed)) {
          expect(r.hit, q).toMatchObject({ kind: "quote-overflow" });
          expect(r.steps.join(""), q).not.toContain("LEAK");
        }
    // Signs that only look like the tag stay.
    for (const s of ["a <b and c", "x < outer"])
      for (const r of both(`Before ${s} [1].`)) expect(r.text).toBe(`Before ${s} [1].`);
  });

  it("where outside material is allowed, shows it only with a real date (G3)", () => {
    for (const d of ['date="2026"', "date='2026'", "date=2026-03", 'lang="en" date="2026-03-04"'])
      for (const r of both(`<outside ${d}>Lanterns burned oil.</outside>`, true)) {
        expect(r.text, d).toBe("Lanterns burned oil.");
        const label = r.events.find((e) => e.type === "label");
        expect(label, d).toMatchObject({ label: { kind: "outside-knowledge", date: expect.stringMatching(/^2026/) } });
      }
    for (const d of ["", 'date=""', 'date="recently"', 'date="20"'])
      for (const r of both(`<outside ${d}>Lanterns burned oil.</outside>`, true)) {
        expect(r.text, d).toBe("");
        expect(r.events).toContainEqual({ type: "check", check: { kind: "outside-removed", reason: "undated" } });
      }
  });

  it("drops an overlong outside block through its end tag, even in small chunks (G3)", () => {
    const reply = `Start. <outside>${"x ".repeat(1100)}TAILSECRET</outside> End.`;
    for (const r of [run([...reply]), run([reply]), run([...reply], true)]) {
      expect(r.text).not.toContain("TAILSECRET");
      expect(r.text).not.toContain("x x");
      expect(r.text).toBe("Start.  End.");
    }
  });

  it("keeps a verified quotation's handle only when it names the quoted passage (G1, G2)", () => {
    for (const r of both('It says "came down from the hills with a lantern" [2].')) {
      const l = kinds(r.events, "label")[0] as Extract<ReleaseEvent, { type: "label" }>;
      expect(l.label.kind).toBe("quotation-verified");
      expect(l.label.handle).toBeUndefined();
      expect(kinds(r.events, "citation")).toHaveLength(0);
      expect(r.text).toBe('It says "came down from the hills with a lantern".');
      expect(r.events).toContainEqual({
        type: "check",
        check: { kind: "citation-dropped", handle: 2, reason: "not-the-source" },
      });
    }
  });

  it("reads several handles in one pair of brackets as separate citations (G1)", () => {
    for (const r of both("Kelmora and the boatmen [1, 2]. Again [2;1] and [1,9].")) {
      expect(r.hit).toBeNull();
      expect(r.text).toBe("Kelmora and the boatmen [1][2]. Again [2][1] and [1].");
      expect(kinds(r.events, "citation")).toHaveLength(2);
      expect(r.events).toContainEqual({ type: "check", check: { kind: "citation-dropped", handle: 9 } });
    }
    // A quotation with several handles is attributed to the one that holds it; the others are dropped.
    for (const r of both('It says "came down from the hills with a lantern" [2, 1].')) {
      const l = kinds(r.events, "label")[0] as Extract<ReleaseEvent, { type: "label" }>;
      expect(l.label).toMatchObject({ kind: "quotation-verified", handle: 1 });
      expect(r.text).toBe('It says "came down from the hills with a lantern" [1].');
    }
    // Brackets that are not a citation group stay text.
    for (const r of both("See [a note] and [1, b].")) expect(r.text).toBe("See [a note] and [1, b].");
  });
});

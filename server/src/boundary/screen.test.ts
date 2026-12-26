// SPDX-License-Identifier: AGPL-3.0-only
// The term index and output screening (BND-24 to BND-29a, B11, BND-I5). All terms are invented.
import { describe, expect, it } from "vitest";
import {
  buildTermIndex,
  deterministicNames,
  knownWithin,
  Matcher,
  matchTerm,
  tokenize,
  type MatchTerm,
} from "./terms.ts";
import { screenAnswer, StreamScreen, withholdMessage, type RevealCheck, type ScreenEvent } from "./screen.ts";
import { tinyView } from "./testing.ts";

const book = tinyView([
  { title: "Front", counts: false, paras: ["In this edition Zorvalith is discussed at length."] },
  {
    title: "One",
    paras: [
      "The rain fell on the town and nobody spoke.",
      "At the gate stood Kelmora, who had walked from the hills with Kelmora's dog.",
      "They talked of rose gardens and the market.",
      "The keeper, called Rose by everyone, closed the gate, and only Rose held the key.",
    ],
  },
  {
    title: "Two",
    paras: [
      "Later that week Velthane Ardo arrived by boat, and with Velthane Ardo came rain.",
      "Kelmora's brother, Dravik, was waiting at Ostrelle, and Dravik loved Ostrelle.",
    ],
  },
  {
    title: "Poems",
    paras: ["A verse about Quillamor and the sea, and of Quillamor again.", "Another verse."],
    units: ["u1", "u2"],
  },
]);

const terms = buildTermIndex(book, [
  { term: "Velthane Ardo", kind: "name", source: "ent-1", entityId: "ent-1" },
  { term: "Zorvalith", kind: "name", source: "ent-2" },
  { term: "Rose", kind: "alias", source: "ent-3" },
]);
const byTerm = (t: string) => terms.find((x) => x.term === t)!;

describe("term index (BND-25, BND-26, ING-35)", { tags: ["unit", "deterministic"] }, () => {
  it("finds names capitalised mid-sentence at least twice", () => {
    const names = deterministicNames(book)
      .map((t) => t.term)
      .sort();
    expect(names).toEqual(expect.arrayContaining(["Kelmora", "Dravik", "Ostrelle", "Quillamor", "Velthane", "Ardo"]));
    // "Rose" is also an ordinary word here; it is still proposed and marked common (BND-26).
    expect(names).toContain("Rose");
    expect(names).not.toContain("Later");
  });
  it("never takes a shortened form for a name, with either apostrophe", () => {
    const view = tinyView([
      {
        title: "One",
        paras: [
          "He said that I’m late, and I’m sorry, and I've come, and I've gone.",
          "She knew That’s so, and That’s all, and we saw Poole’s hat and Poole’s coat, and O’Brien and O’Brien, and Sa’d and Sa’d.",
        ],
      },
    ]);
    const names = deterministicNames(view).map((t) => t.term);
    expect(names.sort()).toEqual(["O’Brien", "Poole", "Sa’d"]);
  });
  it("records the end of the first occurrence in counting text, never in apparatus (B6)", () => {
    expect(byTerm("Kelmora").first).toEqual({ seq: 2, offset: 25 });
    expect(byTerm("Velthane Ardo").first).toMatchObject({ seq: 5 });
    // Only in front matter: it never occurs in counting text, so it is future until whole.
    expect(byTerm("Zorvalith").first).toBeNull();
  });
  it("counts line starts, note references, quotes and paragraph numbers as sentence starts", () => {
    const initial = (text: string, word: string) => tokenize(text).find((t) => t.norm === word)!.initial;
    expect(initial("yearning eyes,\nTurn earthward", "turn")).toBe(true);
    expect(initial("from death.63 The breeze", "the")).toBe(true);
    expect(initial("she said 'Turn again", "turn")).toBe(true);
    expect(initial("[11] Will you not", "will")).toBe(true);
    expect(initial("a certain Will; the", "will")).toBe(false);
  });
  it("treats a common-word term as found only capitalised mid-sentence", () => {
    const rose = byTerm("Rose");
    expect(rose.common).toBe(true);
    expect(rose.first).toMatchObject({ seq: 4 });
  });
  it("tracks occurrences outside units and per unit, for per-unit boundaries", () => {
    const q = byTerm("Quillamor");
    expect(q.firstOutside).toBeNull();
    expect(q.units).toEqual(["u1"]);
    expect(knownWithin(q, { kind: "units", point: { seq: 6, offset: 0 }, unitIds: [] })).toBe(false);
    expect(knownWithin(q, { kind: "units", point: { seq: -1, offset: 0 }, unitIds: ["u1"] })).toBe(true);
    // Under a plain point the unit text before the point counts.
    expect(knownWithin(q, { kind: "point", point: { seq: 7, offset: 30 }, unitIds: [] })).toBe(true);
  });
});

const futureAt = (seq: number): MatchTerm[] =>
  terms.filter((t) => !knownWithin(t, { kind: "point", point: { seq, offset: 999 }, unitIds: [] })).map(matchTerm);

function run(chunks: string[], m: MatchTerm[], reveals: RevealCheck[] = []): { shown: string; hit: unknown } {
  const s = new StreamScreen(new Matcher(m), reveals, (t) => new Matcher(t));
  let shown = "";
  for (const c of chunks) {
    const r = s.push(c);
    shown += r.emit;
    if (r.hit) return { shown, hit: r.hit };
  }
  const r = s.end();
  return { shown: shown + r.emit, hit: r.hit ?? null };
}

describe("stream screening (BND-27, BND-I5)", { tags: ["unit", "deterministic"] }, () => {
  it("shows an answer that says I'm, though the book first says it later (BND-26)", () => {
    const view = tinyView([
      {
        title: "One",
        paras: ["A quiet start.", "He said that I’m late, and I’m sorry, and saw Kelmora, and Kelmora again."],
      },
    ]);
    const future = buildTermIndex(view, []).map(matchTerm);
    expect(run(["I'm glad ", "you asked."], future)).toMatchObject({ shown: "I'm glad you asked." });
    expect(run(["I'm in ", "Kelmora now."], future).hit).toBeTruthy();
  });
  const early = futureAt(3); // after chapter one: Kelmora known, Dravik and Velthane Ardo future
  it("passes an answer with only known terms", () => {
    const r = run(["Kelmora walked ", "from the hills."], early);
    expect(r).toEqual({ shown: "Kelmora walked from the hills.", hit: null });
  });
  it("stops on a future term with possessives, plurals, simple endings and any case", () => {
    for (const text of [
      "Then DRAVIK came.",
      "Dravik's boat.",
      "the Draviks arrived",
      "Ostrelle’s harbour",
      "they Draviked",
    ])
      expect(run([text], early).hit).toMatchObject({ kind: "term" });
  });
  it("never shows a term split across chunks, even partly", () => {
    const chunks = ["He met Dra", "v", "ik at the quay."];
    const r = run(chunks, early);
    expect(r.hit).toMatchObject({ kind: "term", termId: byTerm("Dravik").id });
    expect(r.shown).toBe("He met ");
  });
  it("holds a multi-word term's first word until it is ruled in or out", () => {
    const r = run(["The name Velthane", " Ardo was"], early);
    expect(r.hit).toMatchObject({ termId: byTerm("Velthane Ardo").id });
    expect(r.shown).toBe("The name ");
    // Velthane alone is also a name the builder found; with only the two-word term, a different word releases it.
    const two = early.filter((t) => t.tokens.length === 2);
    expect(run(["Velthane", " went home."], two)).toEqual({ shown: "Velthane went home.", hit: null });
  });
  it("does not flag a common-word term in lower case or at a sentence start", () => {
    const m = futureAt(2); // Rose (the keeper) not yet met
    expect(run(["the rose garden. Rose petals fell."], m).hit).toBeNull();
    expect(run(["I spoke to Rose today."], m).hit).toMatchObject({ termId: byTerm("Rose").id });
  });
  it("does not flag a future word inside an in-bounds phrase around it (a shield)", () => {
    // "Aunt" is a common word, found only where capitalised mid-sentence, so it can still be future where
    // the name around it has been read (seen first at a sentence start). The known name shields it.
    const aunt = matchTerm({ id: "t-aunt", term: "Aunt", common: true });
    const shield: MatchTerm = { ...matchTerm({ id: "s-aunt", term: "Aunt Velmira", common: false }), shield: true };
    const ms = [aunt, shield];
    expect(run(["Then Aunt Velmira wrote."], ms).hit).toBeNull();
    expect(run(["Then Aunt", " Velm", "ira wrote."], ms)).toEqual({ shown: "Then Aunt Velmira wrote.", hit: null });
    expect(run(["Then Aunt Velmira's letter came."], ms).hit).toBeNull();
    // The word alone is still a future term, chunked or not.
    expect(run(["Then Aunt said so."], ms).hit).toMatchObject({ termId: "t-aunt" });
    expect(run(["Then Aunt", " said so."], ms).hit).toMatchObject({ termId: "t-aunt" });
    // The same for whole-text scans (context lint).
    const m = new Matcher(ms);
    expect(m.scan("Then Aunt Velmira wrote.")).toEqual([]);
    expect(m.scan("Then Aunt said so.").map((x) => x.term.id)).toEqual(["t-aunt"]);
    // A future term that starts inside the shield and runs past its end still hits (B11).
    const thorn = matchTerm({ id: "t-thorn", term: "Velmira Thorn", common: false });
    const with3 = [aunt, shield, thorn];
    expect(run(["Then Aunt Velmira Thorn wrote."], with3).hit).toMatchObject({ termId: "t-thorn" });
    expect(run(["Then Aunt Velm", "ira Th", "orn wrote."], with3).hit).toMatchObject({ termId: "t-thorn" });
    expect(new Matcher(with3).scan("Then Aunt Velmira Thorn wrote.").map((x) => x.term.id)).toEqual(["t-thorn"]);
    expect(run(["Then Aunt Velmira wrote."], with3).hit).toBeNull();
  });
  it("keeps the hold-back bounded: a long word is shown once it cannot be a term", () => {
    const s = new StreamScreen(new Matcher(early), [], (t) => new Matcher(t));
    expect(s.push("Supercalifragilistic").emit).toBe("Supercalifragilistic");
  });

  it("regenerates once with a generic instruction, then withholds (BND-27, BND-28)", async () => {
    const instructions: (string | null)[] = [];
    const safety: unknown[] = [];
    const answers = [
      ["Dravik ", "did it."],
      ["Kelmora's brother ", "Dravik did it."],
    ];
    const events: ScreenEvent[] = [];
    for await (const e of screenAnswer({
      newScreen: () => new StreamScreen(new Matcher(early), [], (t) => new Matcher(t)),
      generate: async function* (attempt, instruction) {
        instructions.push(instruction);
        for (const c of answers[attempt]!) yield c;
      },
      onSafety: (e) => safety.push(e),
    }))
      events.push(e);
    expect(instructions[0]).toBeNull();
    expect(instructions[1]).toMatch(/do not confirm/i);
    for (const t of terms) expect(instructions[1]).not.toContain(t.term);
    expect(events).toEqual([
      { type: "text", text: "Kelmora's brother " },
      { type: "retract" },
      { type: "withheld", message: withholdMessage },
    ]);
    expect(safety).toEqual([
      { kind: "future-term-regenerated", termId: byTerm("Dravik").id },
      { kind: "future-term-withheld", termId: byTerm("Dravik").id },
    ]);
    expect(JSON.stringify(safety)).not.toContain("Dravik");
  });

  it("a clean regeneration is shown in full", async () => {
    const out: ScreenEvent[] = [];
    for await (const e of screenAnswer({
      newScreen: () => new StreamScreen(new Matcher(early), [], (t) => new Matcher(t)),
      generate: async function* (attempt) {
        yield attempt === 0 ? "Dravik." : "Someone was waiting.";
      },
      onSafety: () => {},
    }))
      out.push(e);
    expect(out).toEqual([{ type: "text", text: "Someone was waiting." }]);
  });
});

describe("reveal pairs (BND-29a)", { tags: ["unit", "deterministic"] }, () => {
  const t = (id: string, term: string): MatchTerm => matchTerm({ id, term, common: false });
  const pair: RevealCheck = {
    pairId: "pair-1",
    a: [t("a0", "Kelmora")],
    b: [t("b0", "the ferryman")],
    roleWords: [],
    links: [t("l0", "is"), t("l1", "was really"), t("l2", "the same")],
  };
  const role: RevealCheck = {
    pairId: "pair-2",
    a: [t("a1", "Kelmora")],
    b: [],
    roleWords: [t("r0", "thief")],
    links: [],
  };

  it("catches an asserted connection in one sentence, with no model call", () => {
    expect(run(["We learn that Kelmora ", "was really the ferryman."], [], [pair]).hit).toEqual({
      kind: "reveal",
      pairId: "pair-1",
    });
    expect(run(["Kelmora, the thief, ran."], [], [role]).hit).toEqual({ kind: "reveal", pairId: "pair-2" });
  });
  it("does not flag a co-mention without a linking phrase, and records it", () => {
    const s = new StreamScreen(new Matcher([]), [pair], (x) => new Matcher(x));
    const a = s.push("Kelmora waved to the ferryman. ");
    const b = s.end();
    expect(a.hit ?? b.hit).toBeUndefined();
    expect([...(a.coMentions ?? []), ...(b.coMentions ?? [])]).toEqual(["pair-1"]);
    expect(a.emit + b.emit).toBe("Kelmora waved to the ferryman. ");
  });
  it("catches a plain identity statement between the names, either way round, with no link phrases", () => {
    const bare: RevealCheck = { ...pair, pairId: "pair-3", links: [] };
    for (const x of [
      "Kelmora is the ferryman.",
      "The ferryman is Kelmora.",
      "Kelmora goes by the ferryman.",
      "Kelmora's other name is the ferryman.",
      "In truth Kelmora was, in fact, the ferryman all along.",
    ])
      expect(run([x], [], [bare]).hit, x).toEqual({ kind: "reveal", pairId: "pair-3" });
    // Split into tiny chunks it is still caught.
    expect(run("The ferryman is Kelmora.".split(""), [], [bare]).hit).toEqual({ kind: "reveal", pairId: "pair-3" });
    // Other relations and possessives are not identity statements.
    for (const x of [
      "Kelmora is talking to the ferryman.",
      "Kelmora is the ferryman's sister.",
      "Kelmora and the ferryman ate.",
    ])
      expect(run([x], [], [bare]).hit, x).toBeNull();
  });
  it("catches a role revealed for an entity, with the role words in the sentence", () => {
    expect(run(["It was Kelmora who was the thief all along."], [], [role]).hit).toEqual({
      kind: "reveal",
      pairId: "pair-2",
    });
    expect(run(["Kelmora went home."], [], [role]).hit).toBeNull();
  });
  it("holds a sentence that mentions a member until it ends, so a reveal is never shown", () => {
    const s = new StreamScreen(new Matcher([]), [pair], (x) => new Matcher(x));
    expect(s.push("Rain. Kelmora ").emit).toBe("Rain.");
    expect(s.push("is ").emit).toBe("");
    expect(s.push("the ferryman.").hit).toEqual({ kind: "reveal", pairId: "pair-1" });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// An author's answer rests on the book, paragraph by paragraph (PHIL-7, G1, G5): what is held back, asked for
// again or left out, and what needs no citation. The source stands in for `Release`, whose own rules for a
// missing or wrong citation number are in release.test.ts: here a number is either announced or absent.
import { describe, expect, it } from "vitest";
import { GroundedRelease, needsNoPassage } from "./grounding.ts";
import type { ReleaseEvent, ReleaseStep } from "./release.ts";
import type { TurnCitation } from "./store.ts";

const citation = (handle: number): TurnCitation => ({
  handle,
  bookId: "b",
  contentVersion: "v",
  start: { seq: handle, offset: 0 },
  end: { seq: handle, offset: 5 },
  labels: [],
  text: "t",
});
/** Passages 1 to 8 are the author's; 9 is a translator's note. */
function run(text: string, o: { last?: boolean; prior?: string; size?: number } = {}) {
  const seen = new Set<number>();
  const step = (chunk: string): ReleaseStep => {
    const events: ReleaseEvent[] = [];
    for (const piece of chunk.split(/(?=\[\d\])/)) {
      const m = /^\[(\d)\]/.exec(piece);
      if (m && !seen.has(Number(m[1]))) {
        seen.add(Number(m[1]));
        events.push({ type: "citation", citation: citation(Number(m[1])) });
      }
      events.push({ type: "text", text: piece });
    }
    return { events };
  };
  const g = new GroundedRelease(
    { push: step, end: () => ({ events: [] }) },
    { last: o.last ?? false, supports: (c) => c.handle !== 9, ...(o.prior ? { prior: o.prior } : {}) },
  );
  const events: ReleaseEvent[] = [];
  const chunks = o.size === 1 ? text.split(/(?<=\])|(?=\[)|(?<![[\d])(?![\d\]])/) : [text];
  for (const c of chunks) {
    const s = g.push(c);
    events.push(...s.events);
    if (s.hit) return { hit: s.hit.kind, text: "", events };
  }
  const s = g.end();
  events.push(...s.events);
  const shown = events.map((e) => (e.type === "text" ? e.text : "")).join("");
  return { hit: s.hit?.kind ?? null, text: shown, events };
}
const both = (text: string, o: { last?: boolean; prior?: string } = {}) => [run(text, o), run(text, { ...o, size: 1 })];

describe("an author's answer", { tags: ["unit"] }, () => {
  it("passes when each paragraph has a citation, wherever in it", () => {
    const s = "I hold that views disturb us [1]. So look to them.\n\nAnd of loss I wrote the same [2].";
    for (const r of both(s)) expect(r).toMatchObject({ hit: null, text: s });
  });

  it("asks again when it opens with a claim that rests on nothing, and shows none of it", () => {
    for (const s of [
      "I would ban every machine.",
      "I would ban every machine.\n\nViews disturb us [1].",
      "So I say [9].",
    ])
      for (const r of both(s)) {
        expect(r.hit, s).toBe("ungrounded");
        expect(r.events.filter((e) => e.type === "text")).toEqual([]);
      }
  });

  it("leaves out a later paragraph that rests on nothing, and moves the labels after it", () => {
    const g = new GroundedRelease(
      {
        push: () => ({
          events: [
            { type: "citation", citation: citation(1) },
            { type: "text", text: "True [1].\n\n" },
            { type: "text", text: "Invented here.\n\n" },
            { type: "label", label: { kind: "paraphrase", from: 11, to: 19 } },
            { type: "text", text: "Again [1]." },
            { type: "label", label: { kind: "paraphrase", from: 27, to: 32 } },
          ],
        }),
        end: () => ({ events: [] }),
      },
      { last: false, supports: () => true },
    );
    const events = [...g.push("").events, ...g.end().events];
    const text = events.map((e) => (e.type === "text" ? e.text : "")).join("");
    expect(text).toBe("True [1].\n\nAgain [1].");
    const labels = events.flatMap((e) => (e.type === "label" ? [text.slice(e.label.from, e.label.to)] : []));
    expect(labels).toEqual(["Again"]);
    expect(events).toContainEqual({ type: "check", check: { kind: "ungrounded-removed" } });
  });

  it("on the last try leaves out what rests on nothing, and is a hit when that is everything", () => {
    for (const r of both("I would ban them.\n\nViews disturb us [1].", { last: true }))
      expect(r).toMatchObject({ hit: null, text: "Views disturb us [1]." });
    for (const r of both("I would ban them.", { last: true })) expect(r.hit).toBe("ungrounded");
  });

  it("judges a heading or a line that introduces a list with what follows it", () => {
    for (const s of ["I hold two things:\n\n1. Views disturb us [1].", "**On loss**\n\nIt is a return [2]."])
      for (const r of both(s)) expect(r).toMatchObject({ hit: null, text: s });
    for (const r of both("I hold two things:\n\nBan machines.")) expect(r.hit).toBe("ungrounded");
    // A sentence in bold is a claim, not a heading.
    for (const r of both("**Every machine should be banned.**\n\nViews disturb us [1]."))
      expect(r.hit).toBe("ungrounded");
  });

  it("goes on from a cited paragraph that was cut off", () => {
    for (const r of both(" and so to the end.", { prior: "I wrote [1] of views" }))
      expect(r).toMatchObject({ hit: null, text: " and so to the end." });
  });

  it("needs no citation to ask, to be silent, to greet or to say what it is", () => {
    for (const s of [
      "The texts don't address this.",
      "The texts don't address smartphones — the book does not mention them, and I won't guess what I would have thought.",
      "I wrote nothing about that. What makes you ask?",
      "I never wrote about elections.",
      "My essays are silent on this.",
      "The passages here say nothing about it.",
      "It is not mentioned. I cannot say what I would have thought of it.",
      "By what account is it bad for you, and not for your neighbour?",
      "Hello. I am Test Author. What would you like to ask?",
      "I am an AI simulation built from this book.",
    ])
      expect(needsNoPassage(s), s).toBe(true);
  });

  it("does not take a view for silence", () => {
    for (const s of [
      "The texts don't address smartphones, but I would ban them.",
      "The texts don't address smartphones; they are harmless.",
      "I do not consider smartphones good.",
      "I don't think you should own one.",
      "I would tell you to vote.",
      "No.",
      "I would ban AI.",
      "AI is a danger to every soul.",
      "They must never touch a machine.",
      "My book says nothing good of merchants.",
      "I cannot say strongly enough that machines are evil.",
      "A wise man is silent.",
      "The merchant offers nothing.",
      "Welcome death as a friend.",
      "I never speak to fools.",
      "What is good? Only what I sell.",
    ])
      expect(needsNoPassage(s), s).toBe(false);
  });

  it("answers in no time for a sentence made to be slow (a run of capitals)", () => {
    const started = performance.now();
    needsNoPassage("I am " + "A".repeat(400) + "!x");
    needsNoPassage("I am " + "Of The ".repeat(200) + "9");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

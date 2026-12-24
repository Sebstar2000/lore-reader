// SPDX-License-Identifier: AGPL-3.0-only
// What a character knows (fiction FIC-4, BND-22, BND-23): the `narrative.character` horizon rule. Pure:
// it sees only in-bounds facts, and answers which of them this character knows, where in the text the
// character was there to see, and which of their own words show how they speak.
//
// A character knows:
// - a fact with an in-bounds `knownBy` entry for them, and any fact that is common knowledge by then;
// - a fact nobody is recorded as knowing (BND-23), only when they were there where the text gives it;
// - their own words, and words spoken while they were there.
// Never an outside or hindsight fact. Once the text has shown two characters to be one, both count as the
// voice, when the character was there for it: a reveal made to the reader alone tells the character nothing.
// Without that link (an extraction can miss it) each keeps its own knowledge, which is less.
import { comparePoints, type Point } from "@lore/api";
import type { HorizonFact, HorizonInput, HorizonOutput } from "../boundary/horizon.ts";
import type { Citation } from "../boundary/knowledge.ts";

export const characterHorizonId = "narrative.character";
const stateKind = "narrative.character-state";
/** How many of a character's own lines show how they speak (conversation §5: 6 to 12). */
const sampleCount = 8;
/** A line longer than this is used only where the stretch has no shorter one. */
const sampleChars = 240;

const startOf = (f: HorizonFact): Point => f.citations.map((c) => c.start).sort(comparePoints)[0]!;
const endOf = (f: HorizonFact): Point =>
  f.citations
    .map((c) => c.end)
    .sort(comparePoints)
    .at(-1)!;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** There for all of it: every cited block lies in a stretch the character was there for. */
const there = (f: HorizonFact, present: readonly Citation[]): boolean =>
  f.citations.length > 0 &&
  f.citations.every((c) => present.some((p) => c.start.seq >= p.start.seq && c.end.seq <= p.end.seq));

/** The character and every other the text has shown, in bounds and while they were there, to be the same one. */
function selves(id: string, input: HorizonInput): Set<string> {
  const self = new Set([id]);
  const links = input.facts.filter((f) => f.type === "narrative.identity-reveal");
  for (let grew = true; grew;) {
    grew = false;
    const present = presence(self, input);
    for (const f of links)
      if (f.entities.some((x) => self.has(x)) && there(f, present))
        for (const x of f.entities)
          if (!self.has(x)) {
            self.add(x);
            grew = true;
          }
  }
  return self;
}

/**
 * The stretches of text the character was there for: from the block where they first act in a scene to the
 * scene's end, or the whole scene when it is told from their view. A letter puts its writer's words on the
 * page, not the writer in the room, and someone only seen or heard may be asleep, far off or dead, so each of
 * these counts for its own block alone. A scene still going on has no end in
 * bounds, so an appearance after the last finished scene of the section being read runs to the reader's
 * place; any other appearance with no scene around it counts for its own block.
 */
function presence(self: ReadonlySet<string>, input: HorizonInput): Citation[] {
  const scenes = input.facts
    .filter((f) => f.type === "narrative.scene")
    .map((f) => ({ start: startOf(f), end: endOf(f), pov: str(f.payload["povId"]) }));
  const out: Citation[] = scenes.filter((s) => self.has(s.pov)).map((s) => ({ start: s.start, end: s.end }));
  const reading = input.reading;
  const inside = (p: Point, r: Citation): boolean => p.seq >= r.start.seq && p.seq <= r.end.seq;
  for (const f of input.facts) {
    if (f.type !== "narrative.appearance" || !self.has(str(f.payload["characterId"]))) continue;
    const at = startOf(f);
    const own = { start: at, end: endOf(f) };
    if (f.payload["how"] === "writes" || f.payload["how"] === "perceived") {
      out.push(own);
      continue;
    }
    // A block two scenes share opens the later one.
    const scene = scenes.filter((s) => inside(at, s)).sort((a, b) => comparePoints(b.start, a.start))[0];
    if (scene) out.push({ start: at, end: scene.end });
    else if (reading && inside(at, reading) && !scenes.some((s) => inside(s.end, reading) && s.end.seq >= at.seq))
      out.push({ start: at, end: reading.end });
    else out.push(own);
  }
  return out;
}

/** The character's own lines, spread over the story so far, clearly attributed and short ones first. */
function samples(self: ReadonlySet<string>, facts: readonly HorizonFact[]): string[] {
  const own = facts
    .filter((f) => f.type === "narrative.quotation" && f.entities.some((x) => self.has(x)) && str(f.payload["text"]))
    .sort((a, b) => comparePoints(b.stamp, a.stamp) || (a.id < b.id ? -1 : 1));
  const size = Math.max(1, own.length / sampleCount);
  const rank = (f: HorizonFact): number => {
    const n = str(f.payload["text"]).length;
    // The longest line that is not too long shows the most; a clear attribution counts for more.
    return (f.payload["attribution"] === "explicit" ? 1000 : 0) + (n <= sampleChars ? n : -n / 100);
  };
  const out: string[] = [];
  for (let i = 0; i < Math.min(sampleCount, own.length); i++) {
    const part = own.slice(Math.floor(i * size), Math.max(Math.floor(i * size) + 1, Math.floor((i + 1) * size)));
    out.push(part.reduce((a, b) => (rank(b) > rank(a) ? b : a)).id);
  }
  return [...new Set(out)];
}

export function characterHorizon(input: HorizonInput): HorizonOutput {
  const self = selves(input.entityId, input);
  const present = presence(self, input);
  const knows = (f: HorizonFact): boolean => {
    if (f.hindsight || f.outside) return false;
    if (f.common || f.knownBy.some((k) => self.has(k.entityId))) return true;
    if (f.type === "narrative.quotation") return f.entities.some((x) => self.has(x)) || there(f, present);
    return f.knownBy.length === 0 && there(f, present);
  };
  return {
    facts: new Set(input.facts.filter(knows).map((f) => f.id)),
    present,
    self,
    snapshots: new Set([stateKind]),
    samples: samples(self, input.facts),
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
// What a character knows (fiction FIC-4, BND-22, BND-23): the `narrative.character` horizon rule. Pure:
// it sees only in-bounds facts, and answers which of them this character knows, where in the text the
// character was there to see, and which of their own words show how they speak.
//
// When it is unclear whether they know something, it is withheld. A character knows:
// - a fact with an in-bounds `knownBy` entry for them, and any fact that is common knowledge by then;
// - a fact with nothing recorded about who knows it (BND-23), only when they were there where the text gives
//   it. One recorded as known to others, or as learned later, is not known on the strength of being there;
// - their own words, and words spoken while they were there.
// Never an outside or hindsight fact. A passage a fact they do not know rests on is withheld whole, even from
// someone who was in the room: the text says it as plainly as the fact does.
// Once the text has shown two characters to be one, both count as the voice, when the character took part
// where it was shown: a reveal made to the reader alone tells the character nothing. Without that link (an
// extraction can miss it) each keeps its own knowledge, which is less.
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

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Whether every cited block lies in one of these stretches. */
const within = (f: HorizonFact, stretches: readonly Citation[]): boolean =>
  f.citations.length > 0 &&
  f.citations.every((c) => {
    for (let q = c.start.seq; q <= c.end.seq; q++)
      if (!stretches.some((p) => q >= p.start.seq && q <= p.end.seq)) return false;
    return true;
  });
const touches = (f: HorizonFact, stretches: readonly Citation[]): boolean =>
  f.citations.some((c) => stretches.some((p) => c.start.seq <= p.end.seq && c.end.seq >= p.start.seq));

/** How an appearance puts a character on the page: acting or speaking there, rather than seen, heard or writing. */
const active = (f: HorizonFact): boolean => f.payload["how"] === "acts" || f.payload["how"] === "speaks";
const appearance = (f: HorizonFact, self: ReadonlySet<string>): boolean =>
  f.type === "narrative.appearance" && self.has(str(f.payload["characterId"]));
const inside = (p: Point, r: Citation): boolean => p.seq >= r.start.seq && p.seq <= r.end.seq;
const scenesOf = (input: HorizonInput): (Citation & { pov: string })[] =>
  input.facts
    .filter((f) => f.type === "narrative.scene" && f.citations.length)
    .map((f) => ({ start: startOf(f), end: endOf(f), pov: str(f.payload["povId"]) }));
/** The scene a place is in; a block two scenes share opens the later one. */
const sceneAt = <S extends Citation>(p: Point, scenes: readonly S[]): S | undefined =>
  scenes.filter((s) => inside(p, s)).sort((a, b) => comparePoints(b.start, a.start))[0];

/**
 * Whether the fact records one of these characters as knowing it by now. A `witnessed` entry for an event is
 * derived from being on the page (narrative.ts), so it does not count for someone the scene only shows or who
 * only writes, nor for someone who had left: books read before that was checked still carry such entries.
 */
function recordedFor(f: HorizonFact, self: ReadonlySet<string>, input: HorizonInput): boolean {
  const mine = f.knownBy.filter((k) => self.has(k.entityId));
  if (mine.some((k) => k.mode !== "witnessed") || mine.length === 0) return mine.length > 0;
  if (f.type !== "narrative.event" || !f.citations.length) return true;
  const at = startOf(f);
  const scene = sceneAt(at, scenesOf(input));
  const here = input.facts.filter((a) => appearance(a, self) && scene && inside(startOf(a), scene));
  if (!scene || here.length === 0) return true;
  // Acting or speaking by then, and not gone since: the last departure before it is followed by a return.
  const before = (x: HorizonFact): boolean => x.citations.length > 0 && inside(startOf(x), scene);
  const moves = input.facts.filter(
    (x) => x.type === "narrative.event" && before(x) && ids(x.payload["participantIds"]).some((i) => self.has(i)),
  );
  const left = Math.max(
    -1,
    ...moves.filter((x) => x.payload["kind"] === "departure" && endOf(x).seq < at.seq).map((x) => endOf(x).seq),
  );
  return [...here.filter(active), ...(left < 0 ? [] : moves.filter((x) => x.payload["kind"] === "arrival"))].some(
    (x) => startOf(x).seq <= at.seq && startOf(x).seq > left,
  );
}

/** Facts that say these two are one, and that somebody is recorded as knowing. */
const says = (f: HorizonFact, link: HorizonFact): boolean =>
  f.type === "narrative.event" &&
  f.payload["kind"] === "reveal" &&
  link.entities.every((x) => f.entities.includes(x)) &&
  touches(f, link.citations);

/** Citation by citation: an event resting on two places shows a character at each, not all the way between. */
const places = (fs: readonly HorizonFact[]): Citation[] =>
  fs.flatMap((f) => f.citations.map((c) => ({ start: c.start, end: c.end })));
const cited = (input: HorizonInput): HorizonFact[] =>
  input.facts.filter((f) => f.citations.length > 0 && !f.hindsight && !f.outside);
const eventsOf = (self: ReadonlySet<string>, input: HorizonInput): HorizonFact[] =>
  cited(input).filter((f) => f.type === "narrative.event" && ids(f.payload["participantIds"]).some((x) => self.has(x)));
/** Where they come onto the page acting or speaking. */
const entering = (self: ReadonlySet<string>, input: HorizonInput): Citation[] =>
  places(cited(input).filter((f) => appearance(f, self) && active(f)));
/** Their own words, and what they took part in and know. */
const signing = (self: ReadonlySet<string>, input: HorizonInput): Citation[] =>
  places([
    ...cited(input).filter((f) => f.type === "narrative.quotation" && f.entities.some((x) => self.has(x))),
    ...eventsOf(self, input).filter((f) => recordedFor(f, self, input)),
  ]);
const taking = (self: ReadonlySet<string>, input: HorizonInput): Citation[] => [
  ...entering(self, input),
  ...signing(self, input),
];

/**
 * The character and every other the text has shown them, in bounds, to be the same as. The link is theirs only
 * when they are recorded as knowing it, or when the block that shows it shows them taking part (or is told from
 * their view) and nothing it says is recorded as known to others alone.
 */
function selves(id: string, input: HorizonInput): Set<string> {
  const self = new Set([id]);
  const links = input.facts.filter((f) => f.type === "narrative.identity-reveal");
  for (let grew = true; grew;) {
    grew = false;
    const present = presence(self, input);
    for (const f of links) {
      if (!f.entities.some((x) => self.has(x)) || f.entities.every((x) => self.has(x))) continue;
      const told = input.facts.filter((x) => says(x, f) && x.recorded && !x.common);
      const takesPart =
        within(f, present) &&
        within(f, [...taking(self, input), ...scenesOf(input).filter((s) => self.has(s.pov))]) &&
        !input.facts.some((x) => x.recorded && !x.common && touches(x, f.citations) && !recordedFor(x, self, input));
      if (!(told.length ? told.some((x) => recordedFor(x, self, input)) : takesPart)) continue;
      for (const x of f.entities) self.add(x);
      grew = true;
    }
  }
  return self;
}

/**
 * The stretches of text the character was there for, each resting on the text showing it: within one scene,
 * from a block where they act or speak to the last block that shows them still there (another such block,
 * their own words, or an event they took part in). It stops where they leave, starts again only where the
 * text shows them back, and never runs on to the scene's end or the reader's place on the strength of an
 * entrance alone. The whole scene counts when it is told from their view.
 *
 * Being seen, heard of or writing shows no more than that: someone only seen may be asleep, far off or dead,
 * and a letter puts its writer's words on the page beside whatever its reader makes of them. Neither counts.
 * Where no finished scene is recorded (the scene being read, or one extraction missed), only the blocks that
 * themselves show the character count, with nothing filled in between them.
 */
function presence(self: ReadonlySet<string>, input: HorizonInput): Citation[] {
  const scenes = scenesOf(input);
  const out: Citation[] = scenes.filter((s) => self.has(s.pov)).map((s) => ({ start: s.start, end: s.end }));
  const entrances = entering(self, input);
  const events = eventsOf(self, input);
  const signs = signing(self, input);
  const moves = (kind: string): HorizonFact[] => events.filter((f) => f.payload["kind"] === kind);
  const leaves = places(moves("departure"));
  const returns = places(moves("arrival"));
  const back = places(moves("arrival").filter((f) => recordedFor(f, self, input)));

  for (const s of scenes) {
    const here = (x: Citation): boolean => sceneAt(x.start, scenes) === s && x.end.seq <= s.end.seq;
    // What shows them there, in reading order; an entrance or a return can open a stretch, a sign only extend one.
    const shown = [
      ...entrances.filter(here).map((x) => ({ ...x, opens: true })),
      ...back.filter(here).map((x) => ({ ...x, opens: true })),
      ...signs.filter(here).map((x) => ({ ...x, opens: false })),
    ].sort((a, b) => a.start.seq - b.start.seq || Number(b.opens) - Number(a.opens));
    let open: Citation | null = null;
    for (const x of shown) {
      const from: number | undefined = open?.end.seq;
      const left = from !== undefined && leaves.some((l) => l.end.seq >= from && l.end.seq < x.start.seq);
      // They were away for some of what lies before a return, and the text may not say from when.
      const away = from !== undefined && x.start.seq > from && returns.some((r) => r.start.seq === x.start.seq);
      if (open && !left && !away) {
        if (x.end.seq > open.end.seq) open.end = x.end;
      } else if (x.opens) out.push((open = { start: x.start, end: x.end }));
      else open = null;
    }
  }

  const loose = (x: Citation): boolean => !sceneAt(x.start, scenes) && !sceneAt(x.end, scenes);
  const reading = input.reading;
  const since = (x: Citation, y: Citation): boolean =>
    !!reading &&
    inside(x.start, reading) &&
    x.start.seq <= y.start.seq &&
    ![...scenes, ...leaves].some((s) => s.end.seq >= x.start.seq && s.end.seq < y.start.seq);
  for (const x of entrances) if (loose(x)) out.push(x);
  for (const y of signs) if (loose(y) && entrances.some((x) => loose(x) && since(x, y))) out.push(y);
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
  const known = (f: HorizonFact): boolean => f.common || recordedFor(f, self, input);
  // What a fact rests on tells it: where one is recorded as known to others, or learned only later, its blocks
  // are kept from this voice. Facts about where people are and what they say carry no such record.
  const withheld = input.facts
    .filter((f) => f.recorded && !f.hindsight && !f.outside && !known(f))
    .flatMap((f) => f.citations);
  const shown = (f: HorizonFact): boolean => within(f, present) && !touches(f, withheld);
  const knows = (f: HorizonFact): boolean => {
    if (f.hindsight || f.outside) return false;
    if (known(f)) return true;
    if (f.type === "narrative.quotation") return f.entities.some((x) => self.has(x)) || shown(f);
    if (f.type === "narrative.identity-reveal") return f.entities.every((x) => self.has(x)) || shown(f);
    return !f.recorded && shown(f);
  };
  return {
    facts: new Set(input.facts.filter(knows).map((f) => f.id)),
    present,
    withheld,
    self,
    snapshots: new Set([stateKind]),
    samples: samples(self, input.facts),
  };
}

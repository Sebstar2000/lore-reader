// SPDX-License-Identifier: AGPL-3.0-only
// A scripted stand-in for an extraction model answering the `narrative` facet's steps (M16), for tests
// and the offline cost measurement. It knows a cast list written in the test (names as the text writes
// them) and answers from the request alone, so everything it says is in the text it was given: registry
// mentions where the names occur, one scene per step, an appearance where a character is first on the
// page, an event per block naming characters, speakers named in the quotation's block, a recap per
// snapshot step with a dossier and a state for each known character the step's text names, and every
// check supported. It is never a quality measure; recorded live answers replace it (the M16 cassette).
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import type { Scripted } from "./ai.ts";
import { scriptedVerdicts } from "./verify.ts";

export interface CastMember {
  /** Every name the text uses for this entity, as written; the first one met becomes the entity's name. */
  names: string[];
  /** Names the reader learns only from the block containing `at` onward (a late alias). */
  lateNames?: { name: string; at: string }[];
  /** On the page only from the block containing this quote; before it, mentioned only. */
  presentFrom?: string;
  /** In the block containing `at`, the text reveals this entity is the same as `other` (a cast member's first name). */
  sameAs?: {
    other: string;
    at: string;
    /** The registry pass does not report it, as a real model often fails to: only the same-person check does. */
    missed?: boolean;
    /** The registry pass reports it by mistake: asked directly, the model says no. */
    unfounded?: boolean;
    /** The words the same-person check quotes, when not `at` (an earlier hint that only `at` explains). */
    quoted?: string;
  };
  /** Characters the text shows knowing an event in the block containing `at`, and how. */
  knows?: { at: string; mode: string }[];
  /**
   * Later learning: in the block containing `at`, this entity learns the first earlier fact whose statement
   * names `about` (a knowledge update), and how; `public` makes it common knowledge instead.
   */
  learns?: { at: string; mode: string; about: string; public?: boolean }[];
}

interface Block {
  h: string;
  text: string;
}

function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.split("\n")) {
    const m = /^\[(b\d+)\](?: \([^)]*\))? (.*)$/.exec(line);
    if (m) out.push({ h: m[1]!, text: m[2]! });
  }
  return out;
}

/** The registry the request carries: handle, name and aliases. */
function registryOf(req: ChatRequest): { h: string; names: string[] }[] {
  const out: { h: string; names: string[] }[] = [];
  for (const p of req.parts)
    if (p.text.startsWith("Known entities:"))
      for (const m of p.text.matchAll(/^(e\d+): (.+?) \(([^)]*)\)(?:, also (.*))?$/gm))
        out.push({ h: m[1]!, names: [m[2]!, ...(m[4] ? m[4].split(", ") : [])] });
  return out;
}

/** Occurrences of cast names in a block, longest first, never overlapping. */
function occurrences(
  text: string,
  names: readonly { name: string; member: number }[],
): { name: string; member: number; at: number }[] {
  const taken: [number, number][] = [];
  const out: { name: string; member: number; at: number }[] = [];
  for (const n of [...names].sort((a, b) => b.name.length - a.name.length)) {
    let i = text.indexOf(n.name);
    while (i >= 0) {
      const end = i + n.name.length;
      const word = !/[\p{L}\p{N}]/u.test(text[i - 1] ?? " ") && !/[\p{L}\p{N}]/u.test(text[end] ?? " ");
      if (word && !taken.some(([a, b]) => i < b && end > a)) {
        taken.push([i, end]);
        out.push({ ...n, at: i });
      }
      i = text.indexOf(n.name, end);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const snippet = (t: string): string => {
  const m = /^\s*(\S+(?:\s+\S+){0,3})/.exec(t);
  return m ? m[1]! : t.trim();
};

export interface ResponderOptions {
  /** Plant this name in event summaries on a step's first answer (a model recalling the book, ING-36). */
  plant?: string;
  /** Plant this name in each snapshot step's first recap (a model recalling the book in a snapshot, FIC-3). */
  plantSnapshot?: string;
  /** The verifier rejects every claim whose statement matches (to test what verification removes). */
  reject?: RegExp;
}

export function narrativeResponder(
  cast: readonly CastMember[],
  o: ResponderOptions = {},
): {
  respond: (req: ChatRequest) => Scripted;
  calls: string[];
  options: ResponderOptions;
} {
  const calls: string[] = [];
  /** The name each member was first met by (the entity's name in the registry). */
  const firstName = new Map<number, string>();
  /** Registry steps in order, by their first block's text, and where each member is first present. */
  const regOrder = new Map<string, number>();
  const presentAt = new Map<number, { step: number; text: string }>();
  const lateAt = new Map<string, { step: number; text: string }>();
  let regSteps = 0;

  const namesOf = (i: number): string[] => [...cast[i]!.names, ...(cast[i]!.lateNames ?? []).map((l) => l.name)];
  const allNames = cast.flatMap((_, i) => namesOf(i).map((name) => ({ name, member: i })));
  const memberOfHandle = (reg: { h: string; names: string[] }[], h: string): number | undefined => {
    const e = reg.find((x) => x.h === h);
    return e ? cast.findIndex((_, i) => namesOf(i).some((n) => e.names.includes(n))) : undefined;
  };
  const handleOf = (reg: { h: string; names: string[] }[], member: number): string | undefined =>
    reg.find((e) => namesOf(member).some((n) => e.names.includes(n)))?.h;
  /** Whether a step-ordered point (step, block index) is at or after a recorded first point. */
  const reached = (
    rec: { step: number; text: string } | undefined,
    step: number,
    blocks: Block[],
    k: number,
  ): boolean => {
    if (!rec) return false;
    if (rec.step < step) return true;
    if (rec.step > step) return false;
    const j = blocks.findIndex((b) => b.text === rec.text);
    return j >= 0 && j <= k;
  };
  const isPresent = (i: number, step: number, blocks: Block[], k: number): boolean =>
    !cast[i]!.presentFrom || reached(presentAt.get(i), step, blocks, k);
  const usable = (name: string, member: number, step: number, blocks: Block[], k: number): boolean => {
    const late = cast[member]!.lateNames?.find((l) => l.name === name);
    return !late || reached(lateAt.get(name), step, blocks, k);
  };

  const respond = (req: ChatRequest): Scripted => {
    const props = ((req.schema as { properties?: object } | undefined)?.properties ?? {}) as Record<string, unknown>;
    const userText = req.parts
      .filter((p) => p.kind === "user")
      .map((p) => p.text)
      .join("\n");
    const reply = (kind: string, v: unknown): Scripted => {
      calls.push(kind);
      return { text: JSON.stringify(v) };
    };
    const reg = registryOf(req);

    if ("mentions" in props) {
      const blocks = blocksOf(userText);
      const step = blocks[0] ? (regOrder.get(blocks[0].text) ?? regSteps++) : regSteps++;
      if (blocks[0]) regOrder.set(blocks[0].text, step);
      blocks.forEach((b) => {
        cast.forEach((c, i) => {
          if (c.presentFrom && b.text.includes(c.presentFrom) && !presentAt.has(i))
            presentAt.set(i, { step, text: b.text });
          for (const l of c.lateNames ?? [])
            if (b.text.includes(l.at) && !lateAt.has(l.name)) lateAt.set(l.name, { step, text: b.text });
        });
      });
      const list: Record<string, unknown>[] = [];
      const said = new Set<string>();
      blocks.forEach((b, k) => {
        for (const o of occurrences(b.text, allNames)) {
          if (!usable(o.name, o.member, step, blocks, k) || said.has(o.name)) continue;
          said.add(o.name);
          const first = firstName.get(o.member);
          if (!first) firstName.set(o.member, o.name);
          const c = cast[o.member]!;
          const reveal = c.sameAs && !c.sameAs.missed && b.text.includes(c.sameAs.at);
          const other = reveal ? cast.findIndex((m) => m.names[0] === c.sameAs!.other) : -1;
          list.push({
            name: o.name,
            h: b.h,
            quote: o.name,
            present: isPresent(o.member, step, blocks, k),
            aliasOf: first && first !== o.name ? (handleOf(reg, o.member) ?? first) : "",
            sameAs: other >= 0 ? (handleOf(reg, other) ?? firstName.get(other) ?? "") : "",
          });
        }
        // A reveal names the newly connected entity in the revealing block even when it was said earlier.
        cast.forEach((c, i) => {
          if (!c.sameAs || c.sameAs.missed || !b.text.includes(c.sameAs.at)) return;
          const o = occurrences(
            b.text,
            namesOf(i).map((name) => ({ name, member: i })),
          )[0];
          const other = cast.findIndex((m) => m.names[0] === c.sameAs!.other);
          if (!o || other < 0 || list.some((x) => x["h"] === b.h && x["name"] === o.name && x["sameAs"])) return;
          list.push({
            name: o.name,
            h: b.h,
            quote: o.name,
            present: isPresent(i, step, blocks, k),
            aliasOf: "",
            sameAs: handleOf(reg, other) ?? firstName.get(other) ?? "",
          });
        });
      });
      return reply("registry", { mentions: { "narrative.character": list } });
    }

    if ("pairs" in props) {
      // The same-person check: yes only when the revealing words are in the text it was given.
      const blocks = blocksOf(userText);
      const pairs = [...userText.matchAll(/^(p\d+): (.+) \| (.+)$/gm)].map((m) => {
        const members = [m[2]!, m[3]!].map((side) =>
          cast.findIndex((_, i) => namesOf(i).some((n) => side.split(/ \(also |, |\)$/).includes(n))),
        );
        const c = members.map((i) => cast[i]!).find((x) => x.sameAs && x !== undefined);
        const other = c?.sameAs && cast.findIndex((x) => x.names[0] === c.sameAs!.other);
        const shown =
          c?.sameAs &&
          !c.sameAs.unfounded &&
          members.includes(other!) &&
          blocks.some((b) => b.text.includes(c.sameAs!.at));
        const quote = shown ? (c.sameAs!.quoted ?? c.sameAs!.at) : "";
        const h = shown ? (blocks.find((b) => b.text.includes(quote))?.h ?? "") : "";
        return { pair: m[1]!, same: !!shown, h, quote };
      });
      return reply("same", { pairs });
    }

    if ("snapshots" in props) {
      const blocks = blocksOf(userText);
      const ctx = req.parts
        .filter((p) => p.kind === "context")
        .map((p) => p.text)
        .join("\n");
      const previous = new Map(
        [...ctx.matchAll(/^(narrative\.[a-z-]+) (\S+): (.*)$/gm)].map((m) => [`${m[1]!} ${m[2]!}`, m[3]!]),
      );
      const again = req.parts.some((p) => p.text.startsWith("Your previous answer used"));
      // Known characters this text names, by registry handle, each with the block it is first named in.
      const here: { h: string; name: string; aliases: string[]; block: Block; quote: string }[] = [];
      for (const b of blocks)
        for (const occ of occurrences(b.text, allNames)) {
          const e = reg.find((x) => x.names.includes(occ.name));
          if (!e || here.some((x) => x.h === e.h)) continue;
          here.push({ h: e.h, name: e.names[0]!, aliases: e.names.slice(1), block: b, quote: occ.name });
        }
      const soFar = /So far: (.*)\.$/.exec(previous.get("narrative.recap book") ?? "")?.[1]?.split(", ") ?? [];
      const all = [...new Set([...soFar, ...here.map((x) => x.name)])];
      const snapshots: unknown[] = [];
      if (blocks.length)
        snapshots.push({
          kind: "narrative.recap",
          subject: "book",
          text: `Here: ${here.map((x) => x.name).join(", ") || "no one named"}${o.plantSnapshot && !again ? `, and ${o.plantSnapshot}` : ""}. So far: ${all.join(", ") || "no one named"}.`,
          citations: [
            { h: blocks[0]!.h, quote: snippet(blocks[0]!.text) },
            { h: blocks.at(-1)!.h, quote: snippet(blocks.at(-1)!.text) },
          ],
        });
      for (const x of here) {
        const parts =
          Number(/in (\d+) parts/.exec(previous.get(`narrative.character-state ${x.h}`) ?? "")?.[1] ?? 0) + 1;
        const cite = [{ h: x.block.h, quote: x.quote }];
        snapshots.push({
          kind: "narrative.dossier",
          subject: x.h,
          text: `${x.name}${x.aliases.length ? `, also called ${x.aliases.join(", ")}` : ""}.`,
          citations: cite,
        });
        snapshots.push({
          kind: "narrative.character-state",
          subject: x.h,
          text: `${x.name} has been on hand in ${parts} parts.`,
          citations: cite,
        });
      }
      return reply("snapshots", { facts: {}, snapshots });
    }

    if ("updates" in props) {
      const blocks = blocksOf(userText);
      const ctx = req.parts
        .filter((p) => p.kind === "context")
        .map((p) => p.text)
        .join("\n");
      const earlier = [...ctx.matchAll(/^(k\d+) \([^)]*\): (.*)$/gm)].map((m) => ({ k: m[1]!, statement: m[2]! }));
      const updates: unknown[] = [];
      cast.forEach((c, i) => {
        for (const l of c.learns ?? []) {
          const b = blocks.find((x) => x.text.includes(l.at));
          const fact = earlier.find((f) => f.statement.includes(l.about));
          if (!b || !fact || !handleOf(reg, i)) continue;
          updates.push({
            fact: fact.k,
            entities: l.public ? [] : [handleOf(reg, i)],
            mode: l.mode,
            public: l.public === true,
            h: b.h,
            quote: l.at,
          });
        }
      });
      return reply("knowledge", { facts: {}, updates });
    }

    if ("facts" in props) {
      const blocks = blocksOf(userText);
      const step = blocks[0] ? (regOrder.get(blocks[0].text) ?? 0) : 0;
      const scene =
        blocks.length > 0
          ? [
              {
                payload: { placeIds: [], povId: "" },
                entities: [],
                citations: [
                  { h: blocks[0]!.h, quote: snippet(blocks[0]!.text) },
                  { h: blocks.at(-1)!.h, quote: snippet(blocks.at(-1)!.text) },
                ],
                storyTime: "",
              },
            ]
          : [];
      const appearances: unknown[] = [];
      const events: unknown[] = [];
      const appeared = new Set<number>();
      blocks.forEach((b, k) => {
        const here = occurrences(b.text, allNames).filter(
          (o) => handleOf(reg, o.member) && reg.some((e) => e.names.includes(o.name)),
        );
        for (const o of here)
          if (!appeared.has(o.member) && isPresent(o.member, step, blocks, k)) {
            appeared.add(o.member);
            appearances.push({
              payload: { characterId: handleOf(reg, o.member), how: "acts" },
              entities: [],
              citations: [{ h: b.h, quote: o.name }],
            });
          }
        const members = [...new Set(here.map((o) => o.member))];
        if (members.length === 0) return;
        const names = members.map((m) => here.find((o) => o.member === m)!.name);
        const knows = cast.flatMap((c, i) =>
          (c.knows ?? []).filter((x) => b.text.includes(x.at) && handleOf(reg, i)).map((x) => ({ i, ...x })),
        );
        const again = req.parts.some((p) => p.text.startsWith("Your previous answer used"));
        events.push({
          payload: {
            summary: `${names.join(" and ")} ${members.length > 1 ? "are" : "is"} here${o.plant && !again ? `, and so is ${o.plant}` : ""}.`,
            kind: "other",
            participantIds: members.map((m) => handleOf(reg, m)),
            placeIds: [],
            objectIds: [],
            revealedId: "",
            revealWords: [],
          },
          entities: [],
          citations: [{ h: b.h, quote: names[0]! }],
          storyTime: "",
          knownBy: knows.map((x) => ({ entity: handleOf(reg, x.i), h: b.h, quote: x.at, mode: x.mode })),
          common: false,
        });
      });
      void memberOfHandle;
      return reply("pass", {
        facts: {
          "narrative.scene": scene,
          "narrative.appearance": appearances,
          "narrative.event": events,
          "narrative.relationship-state": [],
          "narrative.description": [],
        },
      });
    }

    if ("verdicts" in props) {
      return reply(
        "verify",
        scriptedVerdicts(req, (c) => !o.reject?.test(c.statement)),
      );
    }

    if ("speakers" in props) {
      const ctx = req.parts
        .filter((p) => p.kind === "context")
        .map((p) => p.text)
        .join("\n");
      const blocks = blocksOf(ctx);
      const out = [];
      for (const m of userText.matchAll(/^(q\d+): (.*)$/gm)) {
        const b = blocks.find((x) => x.text.includes(m[2]!.slice(0, 40)));
        const named = b ? occurrences(b.text, allNames).filter((o) => reg.some((e) => e.names.includes(o.name))) : [];
        const members = [...new Set(named.map((o) => o.member))];
        if (b && members.length === 1) {
          const o = named[0]!;
          out.push({ q: m[1]!, speaker: handleOf(reg, o.member)!, confidence: 0.9, h: b.h, quote: o.name });
        } else out.push({ q: m[1]!, speaker: "", confidence: 0, h: "", quote: "" });
      }
      return reply("speakers", { speakers: out });
    }
    throw new Error("the narrative responder does not know this request");
  };
  return { respond, calls, options: o };
}

/** The synthetic story's cast (fixtures/synthetic/synthetic-story, gold.json), as its text writes them. */
export const syntheticCast: CastMember[] = [
  { names: ["Ilsabet Corran", "Ilsabet"] },
  {
    names: ["Toverin Haske", "Haske", "Master Haske"],
    lateNames: [{ name: "Red Callow", at: "Toverin Haske was Red Callow" }],
    // Scripted only to exercise "became common knowledge" (a dated `commonAt`).
    learns: [{ at: "The magistrate dined with Haske every Sunday", mode: "told", about: "Haske", public: true }],
  },
  { names: ["Fenwick Orrow", "Fenwick"], knows: [{ at: "He did not dig", mode: "inferred" }] },
  { names: ["the Grey Factor"] },
  {
    names: ["Dorran Corran", "Dorran"],
    learns: [{ at: "she told him everything", mode: "told", about: "Ilsabet" }],
  },
  { names: ["Aunt Merriwen", "Merriwen Corran", "Aunt Merriwen Corran"], presentFrom: "Aunt Merriwen Corran arrived" },
];
syntheticCast[2]!.sameAs = { other: "the Grey Factor", at: '"Me," said Fenwick Orrow' };

/** The flagship fixture's main cast (a public-domain book: fixtures/books/stevenson-jekyll-hyde). */
export const stevensonCast: CastMember[] = [
  { names: ["Mr. Utterson", "Utterson", "Gabriel John Utterson"] },
  { names: ["Mr. Enfield", "Enfield", "Richard Enfield"] },
  { names: ["Dr. Jekyll", "Henry Jekyll", "Jekyll", "Harry Jekyll"] },
  { names: ["Mr. Hyde", "Edward Hyde", "Hyde"] },
  { names: ["Dr. Lanyon", "Lanyon", "Hastie Lanyon"] },
  { names: ["Poole"] },
  { names: ["Sir Danvers Carew", "Danvers Carew", "Carew"] },
];
stevensonCast[2]!.sameAs = { other: "Mr. Hyde", at: "known by the name of Hyde" };

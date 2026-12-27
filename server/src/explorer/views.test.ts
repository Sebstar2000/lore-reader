// SPDX-License-Identifier: AGPL-3.0-only
// "Who is this?" (EXP-18) and "Where was I?" (WEB-58) through their routes on a real instance: the
// synthetic story extracted by the scripted model, and a reader moved through it. Neither calls a model.
import { afterEach, describe, expect, it } from "vitest";
import { comparePoints, type Locator } from "@lore/api";
import { api } from "../testing/library.ts";
import { syntheticCast } from "../testing/narrative.ts";
import { endOf, extracted, readTo, stopWorlds, synthetic, world, type World } from "../testing/story-world.ts";
import type { Element } from "./elements.ts";
import type { WhoAnswer } from "./who.ts";
import type { Recap } from "../recaps/recap.ts";

afterEach(stopWorlds);

async function who(w: World, bookId: string, text: string): Promise<WhoAnswer> {
  const r = await api(w.admin, "POST", `/api/v1/books/${bookId}/who-is`, { text });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as WhoAnswer;
}
async function recap(w: World, bookId: string): Promise<Recap> {
  const r = await api(w.admin, "GET", `/api/v1/books/${bookId}/recap`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as Recap;
}

describe("views of the book so far", { tags: ["integration"], timeout: 60_000 }, () => {
  it("answer who someone is from what has been read, and nothing for a name not yet learned (EXP-18)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const view = w.app.text.view(bookId);
    const seq = (quote: string): number => endOf(view, quote).seq;
    const calls = w.calls.length;
    const within = (els: Element[], last: number): void => {
      for (const e of els) {
        expect(e.citations.length).toBeGreaterThan(0);
        for (const c of e.citations)
          expect(view.blocks.findIndex((b) => b.id === c.end.blockId)).toBeLessThanOrEqual(last);
      }
    };

    // Before the old name is told, it answers exactly as a name the book never uses.
    const early = seq("He brought it to Ilsabet's room");
    await readTo(w, bookId, version, early);
    const unlearned = await who(w, bookId, "Red Callow");
    expect(unlearned.matches).toEqual([]);
    expect(await who(w, bookId, "Nobody Atall")).toEqual(unlearned);

    const haske = await who(w, bookId, " Toverin Haske’s ");
    expect(haske.matches).toHaveLength(1);
    expect(haske.matches[0]).toMatchObject({ kind: "narrative.character", name: expect.stringContaining("Haske") });
    expect(JSON.stringify(haske)).not.toContain("Callow");
    expect(haske.matches[0]!.summary).not.toBeNull();
    expect(haske.matches[0]!.facts.length).toBeGreaterThan(0);
    expect(haske.matches[0]!.voiceId).toMatch(/^entity:/);
    within([haske.matches[0]!.summary!, ...haske.matches[0]!.facts], early);

    // Part of a name, and a name inside a longer selection; but not a small word, nor a whole passage.
    expect((await who(w, bookId, "Fenwick")).matches.map((m) => m.name)).toEqual(["Fenwick Orrow"]);
    expect((await who(w, bookId, "spoke to Fenwick Orrow again")).matches.map((m) => m.name)).toEqual([
      "Fenwick Orrow",
    ]);
    expect((await who(w, bookId, "the")).matches).toEqual([]);
    expect((await who(w, bookId, `Fenwick Orrow ${"and so on ".repeat(12)}`)).matches).toEqual([]);

    // Named but not met: a card, and no voice (B9).
    const aunt = await who(w, bookId, "Aunt Merriwen");
    expect(aunt.matches).toHaveLength(1);
    expect(aunt.matches[0]!.voiceId).toBeNull();

    // Once told, the old name finds the same person.
    await readTo(w, bookId, version, seq("Toverin Haske was Red Callow"));
    const told = await who(w, bookId, "Red Callow");
    expect(told.matches.map((m) => m.entityId)).toEqual([haske.matches[0]!.entityId]);

    expect(w.calls.length).toBe(calls);
    const bad = await api(w.admin, "POST", `/api/v1/books/${bookId}/who-is`, { text: " " });
    expect(bad.status).toBe(400);
  });

  it("give a recap that stops at the reader point, open books included (WEB-58)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const view = w.app.text.view(bookId);
    const place = (l: Locator) => ({ seq: view.blocks.findIndex((b) => b.id === l.blockId), offset: l.offset });
    const highlight = async (id: string, quote: string): Promise<void> => {
      const end = endOf(view, quote);
      const b = view.blocks[end.seq]!;
      const r = await api(w.admin, "POST", "/api/v1/sync/push", {
        expectedOwner: w.adminId,
        mutations: [
          {
            mutationId: `m-${id}`,
            type: "annotation",
            id,
            op: "create",
            set: {
              bookId,
              kind: "highlight",
              colour: "yellow",
              tagIds: [],
              anchor: {
                contentVersion: version,
                range: {
                  start: { blockId: b.id, offset: end.offset - quote.length },
                  end: { blockId: b.id, offset: end.offset },
                },
                quote: { exact: quote },
              },
            },
          },
        ],
      });
      expect(r.json.results?.[0]?.status, JSON.stringify(r.json)).toBe("applied");
    };

    // Nothing read, nothing to say.
    expect(await recap(w, bookId)).toMatchObject({ summary: null, since: [], notes: [] });

    const here = endOf(view, "I would keep counting, if I were you").seq;
    await readTo(w, bookId, version, here);
    await highlight("ann_earlier", "It was the first lie she had ever told him");
    await highlight("ann_ahead", "The roads told me it was time");
    const check = async (): Promise<Recap> => {
      const r = await recap(w, bookId);
      expect(r.summary).not.toBeNull();
      const point = { seq: here, offset: view.blocks[here]!.text.length };
      for (const e of [r.summary!, ...r.since])
        for (const c of e.citations) expect(comparePoints(place(c.end), point)).toBeLessThanOrEqual(0);
      for (const later of ["Dorran", "Red Callow"]) expect(JSON.stringify(r)).not.toContain(later);
      expect(r.notes.map((n) => n.quote)).toEqual(["It was the first lie she had ever told him"]);
      return r;
    };
    const progressive = await check();
    // An open book lets answers use all of it; the recap still ends where the reader is.
    w.app.instance.db.prepare(`UPDATE book_profiles SET policy = 'open' WHERE book_id = ?`).run(bookId);
    expect(await check()).toEqual(progressive);
  });
});

describe("views at the page on screen", { tags: ["integration"], timeout: 60_000 }, () => {
  it("end at the page a reader turned back to, and refuse a page that is not in the book (BND-1, BND-34, B12)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const view = w.app.text.view(bookId);
    await readTo(w, bookId, version, endOf(view, "Toverin Haske was Red Callow").seq);
    const range = (id: string, offset = 5) => ({ start: { blockId: id, offset: 0 }, end: { blockId: id, offset } });
    const block = view.blocks[endOf(view, "She counted the casks").seq]!;
    const recapAt = (r: ReturnType<typeof range>, v = version) =>
      api(
        w.admin,
        "GET",
        `/api/v1/books/${bookId}/recap?${new URLSearchParams({
          version: v,
          range: `${r.start.blockId}.${r.start.offset},${r.end.blockId}.${r.end.offset}`,
        })}`,
      );
    const whoAt = (position: unknown) =>
      api(w.admin, "POST", `/api/v1/books/${bookId}/who-is`, { text: "Red Callow", position });

    // Both would tell it from the stored place, which is where the name is given.
    expect((await who(w, bookId, "Red Callow")).matches).toHaveLength(1);
    expect(JSON.stringify(await recap(w, bookId))).toMatch(/Dorran|Callow/);
    const page = range(block.id);
    const back = await recapAt(page);
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    expect(JSON.stringify(back.json)).not.toMatch(/Dorran|Callow/);
    expect((await whoAt({ bookId, contentVersion: version, range: page })).json.matches).toEqual([]);

    // A page that cannot be placed is not answered from the stored place in its stead.
    const refused = [
      await recapAt(range("no-such-block")),
      await recapAt(page, "v-unknown"),
      await recapAt({ start: page.end, end: page.start }),
      await whoAt({ bookId, contentVersion: version, range: range("no-such-block") }),
      await whoAt({ bookId, contentVersion: "v-unknown", range: page }),
      await whoAt({ bookId: "another-book", contentVersion: version, range: page }),
    ];
    for (const r of refused) expect(r.json, JSON.stringify(r.json)).toMatchObject({ code: "boundary.unavailable" });
    const bare = await api(w.admin, "GET", `/api/v1/books/${bookId}/recap?range=${block.id}.0,${block.id}.5`);
    expect(bare.status).toBe(400);
    const nowhere = await api(
      w.admin,
      "GET",
      `/api/v1/conversations?version=${version}&range=${block.id}.0,${block.id}.5`,
    );
    expect(nowhere.status).toBe(400);
  });
});

describe("a well-known book (FIC-9, D19)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("tells each reader once that a model may remember it, and the owner can change the mark", async () => {
    const w = await world(syntheticCast);
    const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
    const voices = async () => (await api(w.admin, "GET", `/api/v1/books/${bookId}/voices`)).json;
    // An upload is not assumed to be well known.
    expect((await voices()).memoryNotice).toBeNull();
    const mark = async (wellKnown: unknown) => {
      const book = (await api(w.admin, "GET", `/api/v1/books/${bookId}`)).json;
      return api(w.admin, "PATCH", `/api/v1/books/${bookId}/metadata`, { revision: book.revision, wellKnown });
    };
    expect((await mark("yes")).status).toBe(400);
    const marked = await mark(true);
    expect(marked.json.wellKnown, JSON.stringify(marked.json)).toBe(true);
    const id = (await voices()).memoryNotice.id;
    expect(id).toBe(`memory:${bookId}`);
    await api(w.admin, "POST", `/api/v1/voices/${encodeURIComponent(id)}/notice-seen`);
    expect((await voices()).memoryNotice).toBeNull();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Which engine movements become reading reports (B6, SYNC-21, SYNC-22), and the stored form of preferences.
import { describe, expect, it } from "vitest";
import type { PositionReport } from "@lore/engine";
import { ReadingProgress, toReport, type ReadingState } from "./progress.ts";
import type { SyncClient } from "../sync/client.svelte.ts";
import { DEFAULT_READER_PREFERENCES, fromStored, storedForm } from "./prefs.ts";
import { ReaderPoint } from "./host.ts";

const loc = (blockId: string, offset = 0) => ({ blockId, offset });
const base = {
  locator: loc("b2"),
  visibleRange: { start: loc("b2"), end: loc("b3") },
  sectionId: "s1",
  sectionRole: "body",
  counts: true,
  location: { current: 2, total: 9 },
  progress: { book: 0.2, section: 0.5 },
  dwellMs: 0,
  wordsVisible: 100,
} as unknown as PositionReport;
const id = () => "rep-00000001";

describe("reading reports", { tags: ["unit"] }, () => {
  it("turns an in-order page turn into a span", () => {
    const r = toReport({ ...base, movement: "read", readingSpan: { start: loc("b1"), end: loc("b2") } }, null, id);
    expect(r).toEqual({ reportId: id(), kind: "span", from: loc("b1"), to: loc("b2"), via: "reading" });
  });

  it("leaves listening to the player: a page turned to follow the audio is no report (AUD-44)", () => {
    const r = toReport(
      { ...base, movement: "follow-audio", readingSpan: { start: loc("b1"), end: loc("b2") } },
      null,
      id,
    );
    expect(r).toBeNull();
  });

  it("turns contents, search and scrubber moves into jumps", () => {
    expect(toReport({ ...base, movement: "jump", jumpSource: "toc" }, loc("b0"), id)).toMatchObject({
      kind: "jump",
      from: loc("b0"),
      to: loc("b2"),
    });
  });

  it("sends nothing for opening, restoring and reflowing (B6, SYNC-22)", () => {
    for (const movement of ["open", "restore", "reflow"] as const) {
      expect(toReport({ ...base, movement }, null, id)).toBeNull();
    }
    expect(toReport({ ...base, movement: "read" }, null, id)).toBeNull();
  });
});

describe("the local reader point", { tags: ["unit"] }, () => {
  const order = (l: { blockId: string; offset: number }) => Number(l.blockId.slice(1)) * 1000 + l.offset;
  it("runs ahead only on spans that start at or before it (SYNC-23)", () => {
    const p = new ReaderPoint(loc("b0"), order);
    expect(p.advance({ ...base, movement: "read", readingSpan: { start: loc("b0"), end: loc("b2") } })).toBe(true);
    expect(p.advance({ ...base, movement: "read", readingSpan: { start: loc("b5"), end: loc("b6") } })).toBe(false);
    // Assistive movement carries a span but is not reading (B6, SYNC-23).
    expect(p.advance({ ...base, movement: "assistive", readingSpan: { start: loc("b2"), end: loc("b3") } })).toBe(
      false,
    );
    expect(p.frontier).toEqual(loc("b2"));
  });
});

describe("stored preferences", { tags: ["unit"] }, () => {
  it("stores only what differs from the defaults, and reads back unknown keys as defaults", () => {
    const p = { ...DEFAULT_READER_PREFERENCES, fontSize: 7, theme: "sepia" as const };
    expect(storedForm(p)).toEqual({ fontSize: 7, theme: "sepia" });
    expect(fromStored({ scope: "user", fontSize: 7, unknownKey: 1 })).toEqual({
      ...DEFAULT_READER_PREFERENCES,
      fontSize: 7,
    });
  });
});

describe("reading progress across resets and closing (SYNC-25a, SYNC-29)", { tags: ["unit"] }, () => {
  type Sent = { path: string; body: Record<string, unknown> };
  const stateOf = (passId: string | null, revision: number, generation = 0): ReadingState =>
    ({
      type: "readingState",
      id: "rs",
      ownerId: "u",
      revision,
      deleted: false,
      updatedAt: "",
      body: {
        bookId: "b",
        passId,
        generation,
        contentVersion: "v",
        position: null,
        visibleRange: null,
        frontier: null,
        reachedUnits: [],
        frontierPercent: 0,
      },
    }) as ReadingState;
  const json = (status: number, v: unknown): Response =>
    ({ ok: status < 300, status, json: () => Promise.resolve(v) }) as Response;
  function setup(answers: ((s: Sent) => Response | Promise<Response>)[], state = stateOf("pass-a", 3)) {
    const sent: Sent[] = [];
    const client = {
      ownerId: "u",
      track: () => () => undefined,
      send: (_m: string, path: string, body: Record<string, unknown>) => {
        const s = { path, body: structuredClone(body) };
        sent.push(s);
        const a = answers.shift();
        return Promise.resolve(a ? a(s) : json(500, {}));
      },
    } as unknown as SyncClient;
    const states: ReadingState[] = [];
    const p = new ReadingProgress({ client, bookId: "b", contentVersion: "v", state, onState: (x) => states.push(x) });
    return { p, sent, states };
  }
  const read = { ...base, movement: "read", readingSpan: { start: loc("b2"), end: loc("b3") } } as PositionReport;
  const jumpTo = { ...base, movement: "jump", locator: loc("b9") } as PositionReport;

  it("never rebases or retries a position once the reader closed, even on a conflict from another pass", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { p, sent } = setup([
      async () => {
        await gate;
        return json(200, {
          state: stateOf("pass-b", 5),
          results: [{ reportId: "x", status: "applied" }],
          position: "conflict",
        });
      },
    ]);
    p.record(jumpTo);
    p.close();
    release();
    await p.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body["basis"]).toEqual({ passId: "pass-a", generation: 0 });
    expect(p.unsent()).toBe(false);
  });

  it("rebases the position once while the book is open", async () => {
    const { p, sent } = setup([
      () =>
        json(200, {
          state: stateOf("pass-a", 4),
          results: [{ reportId: "x", status: "applied" }],
          position: "conflict",
        }),
      () => json(200, { state: stateOf("pass-a", 5), results: [], position: "applied" }),
    ]);
    p.record(jumpTo);
    await p.flush();
    expect(sent.map((s) => (s.body["position"] as { baseRevision: number } | undefined)?.baseRevision)).toEqual([3, 4]);
  });

  it("sends reports with the basis they were captured under, one basis a batch, and drops stale ones", async () => {
    const { p, sent } = setup([
      // The first flush learns that another device started again; its reports were stale.
      () =>
        json(200, {
          state: stateOf("pass-b", 5),
          results: [{ reportId: "x", status: "rejected", reason: "stale-basis" }],
          position: "stale",
        }),
      () =>
        json(200, {
          state: stateOf("pass-b", 6),
          results: [{ reportId: "y", status: "applied" }],
          position: "applied",
        }),
    ]);
    p.record(read);
    await p.flush();
    expect(sent[0]!.body["basis"]).toEqual({ passId: "pass-a", generation: 0 });
    expect(p.unsent()).toBe(false);
    p.record(read);
    await p.flush();
    expect(sent[1]!.body["basis"]).toEqual({ passId: "pass-b", generation: 0 });
  });

  it("after closing, keeps unsent reports for a retry but not the position", async () => {
    const { p, sent } = setup([() => json(503, {})]);
    p.record(read);
    p.close();
    await p.flush();
    expect(sent[0]!.body["position"]).toBeDefined();
    expect(p.unsent()).toBe(true);
    const again = setup([() => json(503, {})]);
    again.p.record(jumpTo);
    // A jump is a report too; drop both kinds and check only the position is gone.
    again.p.close();
    await again.p.flush();
    expect((again.p as unknown as { position: unknown }).position).toBeNull();
  });

  it("mark as read says whether the server accepted it, refused it as stale, or never answered (SYNC-24)", async () => {
    const marked = { ...stateOf("pass-a", 4), body: { ...stateOf("pass-a", 4).body, frontier: loc("b9") } };
    const accepted = setup([() => json(200, marked)]);
    expect(await accepted.p.markRead(loc("b9"))).toBe("accepted");
    expect(accepted.states.at(-1)!.body.frontier).toEqual(loc("b9"));

    // Started again elsewhere: the server's current state is taken, and nothing was marked.
    const fresh = stateOf("pass-b", 7);
    const stale = setup([() => json(409, { code: "reading.stale-basis", record: fresh })]);
    expect(await stale.p.markRead(loc("b9"))).toBe("conflict");
    expect(stale.states.at(-1)).toEqual(fresh);
    expect(stale.p.state.body.frontier).toBeNull();

    // Offline, or an answer that could not be read: nothing changes.
    const offline = setup([() => Promise.reject(new Error("offline"))]);
    expect(await offline.p.markRead(loc("b9"))).toBe("failed");
    expect(offline.states).toEqual([]);
    const refused = setup([() => json(400, { code: "invalid" })]);
    expect(await refused.p.markRead(loc("b9"))).toBe("failed");
    expect(refused.p.state.revision).toBe(3);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The conversation client's stream reader and reply layout (WEB-28, WEB-29, WEB-32).
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatRange, parseRange, resumePath, SseParser, streamTurn, type StreamEvent } from "./client.ts";
import { layout } from "./render.ts";

describe("conversation client", { tags: ["unit"] }, () => {
  it("reads server-sent events split anywhere, skipping heartbeats", () => {
    const p = new SseParser();
    const raw =
      'id: 1\nevent: text\ndata: {"text":"Hel"}\n\n: heartbeat\n\nid: 2\nevent: text\ndata: {"text":"lo"}\n\n';
    const out = [...raw].flatMap((c) => p.push(c));
    expect(out).toEqual([
      { id: 1, event: "text", data: { text: "Hel" } },
      { id: 2, event: "text", data: { text: "lo" } },
    ]);
  });

  it("writes and reads the reader route's range", () => {
    const r = { start: { blockId: "b-1", offset: 0 }, end: { blockId: "b.2", offset: 14 } };
    expect(parseRange(formatRange(r))).toEqual(r);
    expect(parseRange("nonsense")).toBeUndefined();
  });

  it("lays out citations, labelled spans and paragraphs", () => {
    const text = 'It says "a lantern" [1]. Lanterns burned oil.\n\nThat is all [2].';
    const quoteFrom = text.indexOf('"a');
    const outsideFrom = text.indexOf("Lanterns");
    const paras = layout(text, [
      { kind: "quotation-verified", from: quoteFrom, to: quoteFrom + 11, handle: 1 },
      { kind: "outside-knowledge", from: outsideFrom, to: outsideFrom + 20, date: "2026" },
    ]);
    expect(paras).toHaveLength(2);
    expect(paras[0]!.map((p) => p.kind)).toEqual(["text", "span", "text", "cite", "text", "span"]);
    expect(paras[1]!.map((p) => p.kind)).toEqual(["text", "cite", "text"]);
  });

  describe("streams that drop (CONV-16)", () => {
    afterEach(() => vi.unstubAllGlobals());
    const frame = (id: number, event: string, data: object): string =>
      `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    /** A response whose body sends `frames`, then fails (when `drop`) or ends. */
    const sse = (frames: string[], drop: boolean): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          // One frame per read, then the drop or the end, so the frames arrive before the error.
          pull(c) {
            const f = frames.shift();
            if (f !== undefined) c.enqueue(new TextEncoder().encode(f));
            else if (drop) c.error(new TypeError("network"));
            else c.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );

    it("reconnects with GET from the last event id until the done event", async () => {
      const calls: { url: string; method: string }[] = [];
      const replies = [
        sse([frame(1, "voice", { phase: "start", turnId: "r1" }), frame(2, "text", { text: "Hel" })], true),
        sse([frame(3, "text", { text: "lo" }), frame(4, "done", { turns: [] })], false),
      ];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        calls.push({ url, method: init.method ?? "GET" });
        return replies.shift()!;
      });
      const seen: StreamEvent[] = [];
      const r = await streamTurn("/api/v1/conversations/c1/turns", { text: "Hi" }, (e) => seen.push(e), {
        resume: (turnId, after) => resumePath("c1", turnId, after),
        wait: async () => {},
      });
      expect(r).toEqual({ ok: true, data: { ended: true, last: 4, turnId: "r1" } });
      expect(calls).toEqual([
        { url: "/api/v1/conversations/c1/turns", method: "POST" },
        { url: "/api/v1/conversations/c1/turns/r1/events?after=2", method: "GET" },
      ]);
      expect(seen.map((e) => e.id)).toEqual([1, 2, 3, 4]);
    });

    it("says the stream did not end when reconnecting keeps failing", async () => {
      let n = 0;
      vi.stubGlobal("fetch", async () =>
        n++ === 0 ? sse([frame(1, "voice", { phase: "start", turnId: "r1" })], true) : sse([], true),
      );
      const r = await streamTurn("/x/turns", {}, () => {}, {
        resume: (t, a) => resumePath("c1", t, a),
        wait: async () => {},
      });
      expect(r).toMatchObject({ ok: true, data: { ended: false, last: 1 } });
      expect(n).toBe(6);
    });
  });
});

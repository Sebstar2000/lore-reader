// SPDX-License-Identifier: AGPL-3.0-only
// The conversation client's stream reader and reply layout (WEB-28, WEB-29, WEB-32).
import { describe, expect, it } from "vitest";
import { formatRange, parseRange, SseParser } from "./client.ts";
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
});

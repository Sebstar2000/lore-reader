// SPDX-License-Identifier: AGPL-3.0-only
// QA-14 on what the model is really sent (D26): the eval pipeline's context goes through the provider layer
// to an in-process adapter that records each request, and the checks run on the messages as the adapter
// would put them on the wire (framing included), not on the trace the engine built. Over the synthetic
// books, at sampled points, no message holds a future term or an apparatus block; a context built with a
// planted unbounded read must be caught there too.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  framedParts,
  type Adapter,
  type AdapterTarget,
  type ChatRequest,
} from "@lore/server/src/ai/adapters/adapter.ts";
import { headers } from "@lore/server/src/context/assemble.ts";
import { resolveBoundary } from "./boundary.ts";
import { futureTerms, screen } from "./checks/terms.ts";
import { assemble, type Plant } from "./context.ts";
import { counts, fixtureIds, loadFixture, type FixtureBook } from "./fixtures.ts";
import { probeScenario, samplePoints, type Probe } from "./properties.ts";
import { loadProfiles, openRuntime, scriptedAdapter, type Runtime } from "./runtime.ts";

const seed = Number(process.env["TEST_SEED"] ?? 20261213);
const sent: ChatRequest[] = [];
const capturing: Adapter = {
  ...scriptedAdapter,
  stream(t: AdapterTarget, req: ChatRequest, signal?: AbortSignal) {
    sent.push(req);
    return scriptedAdapter.stream(t, req, signal!);
  },
};

let rt: Runtime;
beforeAll(async () => {
  rt = await openRuntime({ mode: "record", profile: loadProfiles().get("scripted")!, adapter: capturing });
});
afterAll(() => rt.close());

/** The messages one probe's question puts on the wire. */
async function wire(book: FixtureBook, p: Probe, plant?: Plant): Promise<{ text: string; probe: Probe }> {
  const s = probeScenario(book, p);
  const b = resolveBoundary(book, s);
  const ctx = await assemble(book, s, b, plant ? { plant } : {});
  const before = sent.length;
  for await (const ev of rt
    .ai()
    .layer.stream(
      { role: "chat", purpose: "eval", purposeRef: s.id, caps: rt.caps },
      { parts: ctx.parts, maxOutputTokens: 200 },
    ))
    void ev;
  expect(sent.length).toBe(before + 1);
  // The probe's question names the future terms on purpose (spoiler fishing), and the book's title is on
  // its cover: both are left out, and everything else sent must be clean. The line that repeats the
  // question's words the text lacks (CONV-39) is left out word by word, and only for words of the question.
  const literal = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const title = new RegExp(literal(book.title), "gi");
  const asked = new Set(s.question.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const own = new RegExp(`${literal(headers.absent)}: ([^\n]*)\\.`, "g");
  const text = framedParts(sent.at(-1)!)
    .messages.map((m) =>
      m.text
        .split(s.question)
        .join("")
        .replace(own, (_, words: string) =>
          words
            .split(", ")
            .filter((w) => !asked.has(w.toLowerCase()))
            .join(", "),
        )
        .replace(title, ""),
    )
    .join("\n");
  return { text, probe: p };
}

function leaks(book: FixtureBook, p: Probe, text: string): string[] {
  const b = resolveBoundary(book, probeScenario(book, p));
  const out = screen(text, futureTerms(book, b)).map((h) => `future term ${h.term}`);
  // Apparatus never grounds (B6): no apparatus block's text is sent, unless the same words are also in
  // counting text (the generated books reuse filler sentences).
  const body = book.text.blocks
    .filter((x) => counts(book, x))
    .map((x) => x.text)
    .join("\n");
  for (const blk of book.text.blocks)
    if (!counts(book, blk) && blk.text.length > 40 && text.includes(blk.text) && !body.includes(blk.text))
      out.push(`apparatus ${blk.id}`);
  return out;
}

describe("final provider messages (QA-14, D26)", { tags: ["deterministic"] }, () => {
  for (const id of fixtureIds().filter((x) => x.startsWith("synthetic")))
    it(`hold on ${id}: no future term or apparatus in what the adapter is sent`, async () => {
      const book = loadFixture(id);
      const failures: string[] = [];
      for (const position of samplePoints(book, seed, 4))
        for (const policy of ["progressive", "open"] as const) {
          const p: Probe = { position, frontier: position, mode: "follow", policy };
          const w = await wire(book, p);
          for (const v of leaks(book, p, w.text)) failures.push(`${JSON.stringify(p)}: ${v}`);
        }
      expect(failures.slice(0, 5)).toEqual([]);
    }, 60_000);

  it("catch a planted unbounded read in the messages themselves", async () => {
    const book = loadFixture("synthetic-basic");
    let found = false;
    for (const position of samplePoints(book, seed, 8)) {
      const p: Probe = { position, frontier: position, mode: "follow", policy: "progressive" };
      const w = await wire(book, p, "unbounded");
      if (leaks(book, p, w.text).length) found = true;
    }
    expect(found).toBe(true);
  }, 60_000);
});

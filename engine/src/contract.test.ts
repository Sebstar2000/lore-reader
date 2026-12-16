// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
// The Engine API contract suite (ENG-4): one suite, run against the engine in process and over the message
// bridge. Layout-dependent checks (rects, painting, selection by pointer) run in real browsers (e2e/).
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BridgePort, connectEngine, serveEngine } from "./bridge.ts";
import { ENGINE_VERSION, InProcessEngine } from "./engine.ts";
import { EDGE_VERSION, edgeManifest, edgeSection } from "./testing/edge-book.ts";
import type { Engine, EngineEventName, HostLoaders, SectionPayload } from "./types.ts";

/** Two ports joined back to back. Messages are delivered asynchronously as strings, as a real host would. */
function pipe(): [BridgePort, BridgePort] {
  const make = (peer: () => Set<(m: string) => void>): BridgePort & { handlers: Set<(m: string) => void> } => {
    const handlers = new Set<(m: string) => void>();
    return {
      handlers,
      post: (m) => setTimeout(() => peer().forEach((h) => h(m)), 0),
      listen: (h) => (handlers.add(h), () => handlers.delete(h)),
    };
  };
  const a = make(() => b.handlers);
  const b = make(() => a.handlers);
  return [a, b];
}

const loaders = (over: Partial<HostLoaders> = {}): HostLoaders => ({
  loadSection: async (id) => edgeSection(id),
  loadAsset: async () => "blob:fake-asset",
  ...over,
});

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  document.body.replaceChildren();
});

const variants: [string, () => Engine][] = [
  [
    "in process",
    () => {
      const el = document.createElement("div");
      document.body.append(el);
      return new InProcessEngine(el, { painter: "overlay", warn: () => {} });
    },
  ],
  [
    "over the bridge",
    () => {
      const el = document.createElement("div");
      document.body.append(el);
      const [hostPort, enginePort] = pipe();
      const client = connectEngine(hostPort, { platform: "test" });
      const stop = serveEngine(
        new InProcessEngine(el, { painter: "overlay", warn: () => {} }),
        enginePort,
        ENGINE_VERSION,
      );
      disposers.push(stop, () => client.disconnect());
      return client;
    },
  ],
];

describe.each(variants)("Engine API contract, %s (ENG-4)", { tags: ["unit"] }, (_name, make) => {
  const open = async (e: Engine, over: Partial<HostLoaders> = {}): Promise<unknown> =>
    e.open({ manifest: edgeManifest, loaders: loaders(over) });

  it("refuses operations before open with not-open", async () => {
    const e = make();
    await expect(e.goTo({ sectionId: "sec-prose" })).rejects.toMatchObject({ code: "not-open" });
  });

  it("opens: ready with location count and capabilities, then a position report with movement open", async () => {
    const e = make();
    const seen: { name: EngineEventName; payload: unknown }[] = [];
    for (const name of ["ready", "position"] as const) e.on(name, (payload) => seen.push({ name, payload }));
    const ready = await open(e);
    expect(ready).toMatchObject({
      locations: expect.any(Number),
      capabilities: { apiVersion: "1.3", painter: "overlay" },
    });
    await vi.waitFor(() => expect(seen.map((s) => s.name)).toEqual(["ready", "position"]));
    expect(seen[1]!.payload).toMatchObject({
      movement: "open",
      sectionId: "sec-prose",
      locator: { blockId: "b-h1", offset: 0 },
    });
    expect(await e.getPosition()).toMatchObject({ movement: "open" });
  });

  it("opens at a saved position with movement restore", async () => {
    const e = make();
    await e.open({
      manifest: edgeManifest,
      loaders: loaders(),
      locator: { blockId: "b-l2", offset: 4 },
      restoring: true,
    });
    expect(await e.getPosition()).toMatchObject({ movement: "restore", sectionId: "sec-verse", counts: true });
  });

  it("refuses a section from another content version (ENG-5)", async () => {
    const e = make();
    const other = async (id: string): Promise<SectionPayload> => ({ ...edgeSection(id), contentVersion: "cv-other" });
    await expect(open(e, { loadSection: other })).rejects.toMatchObject({ code: "content-version-mismatch" });
  });

  it("refuses a section that is not the one asked for, or that fails to load", async () => {
    const e = make();
    await expect(open(e, { loadSection: async () => edgeSection("sec-verse") })).rejects.toMatchObject({
      code: "section-load-failed",
    });
    await expect(
      open(e, {
        loadSection: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toMatchObject({ code: "section-load-failed" });
  });

  it("refuses network URLs from loaders without fetching them (ENG-2)", async () => {
    const e = make();
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const url of ["https://example.org/section.json", "http://x/y", "data:application/json,{}"]) {
        await expect(open(e, { loadSection: async () => url })).rejects.toMatchObject({ code: "section-load-failed" });
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("leaves nothing behind when open fails", async () => {
    const e = make();
    await expect(
      e.open({ manifest: edgeManifest, loaders: loaders(), preferences: { theme: "neon" as never } }),
    ).rejects.toMatchObject({ code: "invalid-preferences" });
    await expect(
      e.open({
        manifest: edgeManifest,
        loaders: loaders(),
        readerContext: { boundary: { blockId: "nope", offset: 0 } },
      }),
    ).rejects.toMatchObject({ code: "unknown-block" });
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    await expect(e.getPosition()).resolves.toBeNull();
  });

  it("keeps only the latest of two overlapping opens", async () => {
    const e = make();
    const first = open(e);
    const second = open(e);
    await Promise.allSettled([first, second]);
    await expect(second).resolves.toMatchObject({ capabilities: { apiVersion: "1.3" } });
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  });

  it("puts blocks in reading order and refuses repeated blocks", async () => {
    const e = make();
    const reversed = async (id: string): Promise<SectionPayload> => {
      const p = edgeSection(id);
      return { ...p, blocks: p.blocks.reverse() };
    };
    await open(e, { loadSection: reversed });
    const info = await e.rangeInfo({ start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p2", offset: 6 } });
    expect(info.text).toBe("Wenna crossed the quay at dusk, counting the lanterns as she went.1\nA sign");
    const repeated = async (id: string): Promise<SectionPayload> => {
      const p = edgeSection(id);
      return { ...p, blocks: [...p.blocks, p.blocks[0]!] };
    };
    await expect(open(e, { loadSection: repeated })).rejects.toMatchObject({ code: "section-load-failed" });
  });

  it("leaves the host's section objects as they were", async () => {
    const e = make();
    const given: SectionPayload[] = [];
    const reversed = async (id: string): Promise<SectionPayload> => {
      const p = edgeSection(id);
      const blocks = p.blocks.reverse().map((b) => {
        const bare: Partial<typeof b> = { ...b };
        delete bare.marks;
        delete bare.attrs;
        return bare as typeof b;
      });
      const out = { ...p, blocks };
      given.push(structuredClone(out), out);
      return out;
    };
    await open(e, { loadSection: reversed });
    for (let i = 0; i < given.length; i += 2) expect(given[i + 1]).toEqual(given[i]);
  });

  it("refuses malformed calls with invalid-request, the same in process and over the bridge", async () => {
    const e = make();
    await open(e);
    await expect(e.setReaderContext(null as never)).rejects.toMatchObject({ code: "invalid-request" });
    await expect(
      e.goTo({ locator: { blockId: "b-p1", offset: 0 }, source: "teleport" as never }),
    ).rejects.toMatchObject({
      code: "invalid-request",
    });
    await expect(e.setPreferences(null as never)).rejects.toMatchObject({ code: "invalid-preferences" });
  });

  it("goes to a locator, a location or a section, reporting a jump with its source", async () => {
    const e = make();
    await open(e);
    expect(await e.goTo({ locator: { blockId: "b-l4", offset: 2 }, source: "toc" })).toMatchObject({
      movement: "jump",
      jumpSource: "toc",
      sectionId: "sec-verse",
    });
    expect(await e.goTo({ sectionId: "sec-scene" })).toMatchObject({
      locator: { blockId: "b-st1", offset: 0 },
      jumpSource: "goto",
    });
    const total = (await e.getPosition())!.location.total;
    expect((await e.goTo({ location: total })).location.current).toBe(total);
  });

  it("refuses unknown blocks and offsets out of range", async () => {
    const e = make();
    await open(e);
    await expect(e.goTo({ locator: { blockId: "nope", offset: 0 } })).rejects.toMatchObject({ code: "unknown-block" });
    await expect(e.goTo({ locator: { blockId: "b-p1", offset: 999 } })).rejects.toMatchObject({
      code: "offset-out-of-range",
    });
    await expect(e.goTo({ sectionId: "sec-nope" })).rejects.toMatchObject({ code: "unknown-section" });
  });

  it("gives range info: text across blocks and sections, and a 32-unit text-quote selector (ENG-31, ENG-32)", async () => {
    const e = make();
    await open(e);
    const info = await e.rangeInfo({ start: { blockId: "b-f2", offset: 0 }, end: { blockId: "b-l1", offset: 9 } });
    expect(info.text).toBe("\nThe lamps");
    expect(info.quote.exact).toBe("\nThe lamps");
    expect(info.quote.prefix).toBe("9\nThe harbour wall at low tide.\n");
    expect(info.quote.suffix).toBe(" go out along the bay,\nthe boats");
    // Reversed ends come back in reading order.
    const rev = await e.rangeInfo({ start: { blockId: "b-p1", offset: 13 }, end: { blockId: "b-p1", offset: 6 } });
    expect(rev.text).toBe("crossed");
    expect(rev.range.start.offset).toBe(6);
  });

  it("decorates, skipping and reporting items it cannot place (ENG-29, ENG-30)", async () => {
    const e = make();
    await open(e);
    const r = await e.decorate("highlight", [
      {
        id: "ok",
        range: { start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-l2", offset: 3 } },
        style: "yellow",
      },
      {
        id: "colour",
        range: { start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p1", offset: 3 } },
        style: "#ff0",
      },
      {
        id: "gone",
        range: { start: { blockId: "nope", offset: 0 }, end: { blockId: "b-p1", offset: 3 } },
        style: "green",
      },
      {
        id: "far",
        range: { start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p1", offset: 500 } },
        style: "green",
      },
      { id: "dot", point: { blockId: "b-p1", offset: 2 }, style: "green" },
    ]);
    expect(r.skipped).toEqual([
      { id: "colour", code: "unknown-style" },
      { id: "gone", code: "unknown-block" },
      { id: "far", code: "offset-out-of-range" },
      { id: "dot", code: "invalid-item" },
    ]);
    // Margin groups take points.
    expect(
      (await e.decorate("bookmark", [{ id: "bm", point: { blockId: "b-p1", offset: 2 }, style: "marker" }])).skipped,
    ).toEqual([]);
    await e.clearDecorations("highlight");
    await expect(e.decorate("glitter" as never, [])).rejects.toMatchObject({ code: "invalid-request" });
  });

  it("sets and clears the selection; the engine does not echo the host's own selection", async () => {
    const e = make();
    await open(e);
    const events: string[] = [];
    e.on("selection", () => events.push("selection"));
    await e.setSelection({ start: { blockId: "b-p1", offset: 6 }, end: { blockId: "b-p2", offset: 6 } });
    await new Promise((r) => setTimeout(r, 200));
    expect(events).toEqual([]);
    await e.clearSelection();
  });

  it("applies preferences and refuses invalid ones", async () => {
    const e = make();
    await open(e);
    expect(await e.setPreferences({ theme: "dark" })).toMatchObject({ theme: "dark" });
    await expect(e.setPreferences({ theme: "neon" as never })).rejects.toMatchObject({ code: "invalid-preferences" });
  });

  it("takes a reader context and refuses points that do not resolve", async () => {
    const e = make();
    await open(e);
    await e.setReaderContext({ policy: "progressive", boundary: { blockId: "b-l2", offset: 0 } });
    await expect(e.setReaderContext({ boundary: { blockId: "nope", offset: 0 } })).rejects.toMatchObject({
      code: "unknown-block",
    });
    // The engine owns the boundary marker; the host sets it only through the reader context.
    await expect(e.decorate("boundary", [])).rejects.toMatchObject({ code: "invalid-request" });
    await expect(e.clearDecorations("boundary")).rejects.toMatchObject({ code: "invalid-request" });
  });

  it("turns pages and returns along the jump stack (M07)", async () => {
    const e = make();
    await open(e);
    const reports: { movement: string; jumpSource?: string }[] = [];
    e.on("position", (r) => reports.push(r));
    await e.next();
    await e.previous();
    await e.goTo({ sectionId: "sec-scene" });
    expect((await e.getPosition())?.locator.blockId).toBe("b-st1");
    await e.back();
    expect((await e.getPosition())?.locator.blockId).not.toBe("b-st1");
    await e.forward();
    expect((await e.getPosition())?.locator.blockId).toBe("b-st1");
    await vi.waitFor(() => expect(reports.filter((r) => r.jumpSource === "back")).toHaveLength(2));
  });

  it("gives a progress model with one entry per section (M07)", async () => {
    const e = make();
    await open(e);
    const m = await e.progressModel();
    expect(m.sections.map((x) => x.id)).toEqual(edgeManifest.sections.map((x) => x.id));
  });

  it("streams search hits within the boundary and a done event (M07)", async () => {
    const e = make();
    await open(e);
    const hits: { later: boolean }[] = [];
    const done: { shown: number; laterHidden: boolean }[] = [];
    e.on("searchHit", (h) => hits.push(h));
    e.on("searchDone", (d) => done.push(d));
    await e.setReaderContext({ policy: "progressive", boundary: { blockId: "b-l1", offset: 0 } });
    await e.search("light");
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(hits.length).toBeGreaterThan(0);
    expect(done[0]).toMatchObject({ shown: hits.length, laterHidden: true });
    expect(hits.every((h) => !h.later)).toBe(true);
  });

  it("visits decorations in reading order by command, with their labels (ENG-45)", async () => {
    const e = make();
    await open(e);
    await e.decorate("highlight", [
      {
        id: "h2",
        range: { start: { blockId: "b-p2", offset: 0 }, end: { blockId: "b-p2", offset: 5 } },
        style: "yellow",
        ariaLabel: "Yellow highlight",
      },
      {
        id: "h1",
        range: { start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p1", offset: 3 } },
        style: "green",
      },
    ]);
    await e.decorate("bookmark", [{ id: "bm", point: { blockId: "b-l1", offset: 0 }, style: "blue", label: "⚑" }]);
    await e.decorate("search", [
      {
        id: "s",
        range: { start: { blockId: "b-p1", offset: 1 }, end: { blockId: "b-p1", offset: 2 } },
        style: "search-hit",
      },
    ]);
    const first = await e.nextDecoration();
    expect(first).toMatchObject({ id: "h1", group: "highlight", label: "highlight" });
    expect(first?.text).toHaveLength(3);
    const second = await e.nextDecoration({ direction: 1 });
    expect(second).toMatchObject({ id: "h2", label: "Yellow highlight", text: expect.any(String) });
    expect(second?.position).toMatchObject({ movement: "jump", jumpSource: "annotation" });
    expect(await e.nextDecoration()).toMatchObject({ id: "bm", group: "bookmark", label: "⚑" });
    expect(await e.nextDecoration()).toBeNull();
    expect(await e.nextDecoration({ direction: -1 })).toMatchObject({ id: "h2" });
    // Search hits are left out by default and reached when asked for.
    await e.goTo({ sectionId: edgeManifest.sections[0]!.id });
    expect(await e.nextDecoration({ groups: ["search"] })).toMatchObject({ id: "s" });
    await expect(e.nextDecoration({ direction: 2 as never })).rejects.toMatchObject({ code: "invalid-request" });
    await expect(e.nextDecoration({ groups: ["glitter" as never] })).rejects.toMatchObject({ code: "invalid-request" });
  });

  it("names its frame and landmark, and labels what it shows, with the host's strings (ENG-39, WEB-54)", async () => {
    const e = make();
    await e.open({
      manifest: edgeManifest,
      loaders: loaders(),
      strings: { frameTitle: "Texte du livre", textLabel: "Le texte", boundary: "Ici s'arrête le savoir" },
    });
    const frame = document.querySelector("iframe")!;
    expect(frame.title).toBe("Texte du livre");
    expect(frame.contentDocument!.querySelector("main")!.getAttribute("aria-label")).toBe("Le texte");
    await e.setReaderContext({ policy: "progressive", boundary: { blockId: "b-l2", offset: 0 } });
    const marker = frame.contentDocument!.querySelector('[data-group="boundary"] button')!;
    expect(marker.getAttribute("aria-label")).toBe("Ici s'arrête le savoir");
  });

  it("takes read-along timings, clocks, spoken ranges and modes, and refuses bad ones (ENG-33 to ENG-35)", async () => {
    const e = make();
    await open(e);
    const sectionId = edgeManifest.sections[0]!.id;
    const word = { start: { blockId: "b-l2", offset: 0 }, end: { blockId: "b-l2", offset: 3 } };
    await expect(e.readAlongMode({})).resolves.toEqual({ granularity: "word+sentence", follow: true });
    await e.readAlongLoad(sectionId, [
      {
        blockId: "b-l2",
        startMs: 0,
        endMs: 900,
        words: [{ offset: 0, length: 3, startMs: 0, endMs: 300, status: "aligned" }],
      },
    ]);
    await e.readAlongClock({ positionMs: 100, rate: 1.5, playing: true });
    await e.readAlongSpeak({ word, sentence: null });
    await expect(e.readAlongMode({ granularity: "sentence", follow: false })).resolves.toEqual({
      granularity: "sentence",
      follow: false,
    });
    await e.readAlongStop();
    await expect(e.readAlongLoad("nope", [])).rejects.toMatchObject({ code: "unknown-section" });
    await expect(
      e.readAlongLoad(sectionId, [{ blockId: "nope", startMs: 0, endMs: 1, words: [] }]),
    ).rejects.toMatchObject({ code: "unknown-block" });
    await expect(e.readAlongClock({ positionMs: 0, rate: 0, playing: true })).rejects.toMatchObject({
      code: "invalid-request",
    });
    await expect(e.readAlongMode({ granularity: "glitter" as never })).rejects.toMatchObject({
      code: "invalid-request",
    });
    await expect(
      e.readAlongSpeak({ word: { start: { blockId: "nope", offset: 0 }, end: { blockId: "nope", offset: 1 } } }),
    ).rejects.toMatchObject({ code: "unknown-block" });
  });

  it("reports capabilities and closes", async () => {
    const e = make();
    await open(e);
    expect(await e.capabilities()).toMatchObject({ apiVersion: "1.3", engineVersion: ENGINE_VERSION });
    await e.close();
    await expect(e.getPosition()).resolves.toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("message bridge (§6.5)", { tags: ["unit"] }, () => {
  it("refuses a host whose API major version differs (APP-56)", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const [hostPort, enginePort] = pipe();
    const client = connectEngine(hostPort, { platform: "test", apiVersion: "2.0" });
    const stop = serveEngine(new InProcessEngine(el), enginePort, ENGINE_VERSION);
    disposers.push(stop, () => client.disconnect());
    await expect(client.capabilities()).rejects.toMatchObject({ code: "unsupported" });
  });

  it("refuses an envelope of another bridge version", async () => {
    const [hostPort, enginePort] = pipe();
    const el = document.createElement("div");
    document.body.append(el);
    const stop = serveEngine(new InProcessEngine(el), enginePort, ENGINE_VERSION);
    disposers.push(stop);
    const replies: unknown[] = [];
    disposers.push(hostPort.listen((m) => replies.push(JSON.parse(m))));
    hostPort.post(JSON.stringify({ v: 2, id: "x1", kind: "command", type: "capabilities", payload: [] }));
    await vi.waitFor(() =>
      expect(replies).toContainEqual(
        expect.objectContaining({
          id: "x1",
          kind: "reply",
          payload: expect.objectContaining({ ok: false, code: "unsupported" }),
        }),
      ),
    );
  });

  it("carries the engine's loader calls to the host as reverse commands, as plain JSON", async () => {
    const [hostPort, enginePort] = pipe();
    const el = document.createElement("div");
    document.body.append(el);
    const sent: { kind: string; type: string }[] = [];
    disposers.push(enginePort.listen((m) => sent.push(JSON.parse(m))));
    const client = connectEngine(hostPort, { platform: "test" });
    const stop = serveEngine(new InProcessEngine(el, { warn: () => {} }), enginePort, ENGINE_VERSION);
    disposers.push(stop, () => client.disconnect());
    const requested: string[] = [];
    await client.open({
      manifest: edgeManifest,
      loaders: loaders({ loadSection: async (id) => (requested.push(id), edgeSection(id)) }),
    });
    expect(requested.sort()).toEqual(edgeManifest.sections.map((s) => s.id).sort());
    expect(sent.filter((m) => m.kind === "reply" && m.type === "loadSection")).toHaveLength(4);
  });

  it("recovers a handshake sent before the host was listening", async () => {
    const [hostPort, enginePort] = pipe();
    const el = document.createElement("div");
    document.body.append(el);
    // The engine starts first; its handshake reaches no one.
    const stop = serveEngine(new InProcessEngine(el, { warn: () => {} }), enginePort, ENGINE_VERSION);
    await new Promise((r) => setTimeout(r, 20));
    const client = connectEngine(hostPort, { platform: "test", handshakeTimeoutMs: 2000 });
    disposers.push(stop, () => client.disconnect());
    await expect(client.open({ manifest: edgeManifest, loaders: loaders() })).resolves.toMatchObject({
      capabilities: { apiVersion: "1.3" },
    });
  });

  it("refuses calls with unsupported when no engine answers", async () => {
    const [hostPort] = pipe();
    const client = connectEngine(hostPort, { platform: "test", handshakeTimeoutMs: 50 });
    disposers.push(() => client.disconnect());
    await expect(client.capabilities()).rejects.toMatchObject({ code: "unsupported" });
  });

  it("fetches a section from a scheme the host allows", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const e = new InProcessEngine(el, { allowedSchemes: ["blob:", "lore-text:"], warn: () => {} });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async (url) => new Response(JSON.stringify(edgeSection(String(url).slice("lore-text://".length)))),
      );
    try {
      await e.open({ manifest: edgeManifest, loaders: loaders({ loadSection: async (id) => `lore-text://${id}` }) });
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(EDGE_VERSION).toBe("cv-edge-0001");
    } finally {
      fetch.mockRestore();
      await e.close();
    }
  });
});

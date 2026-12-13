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
      capabilities: { apiVersion: "1.0", painter: "overlay" },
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

  it("refuses network URLs from loaders (ENG-2)", async () => {
    const e = make();
    await expect(open(e, { loadSection: async () => "https://example.org/section.json" })).rejects.toMatchObject({
      code: "section-load-failed",
    });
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
      { id: "far", point: { blockId: "b-p1", offset: 500 }, style: "green" },
    ]);
    expect(r.skipped).toEqual([
      { id: "colour", code: "unknown-style" },
      { id: "gone", code: "unknown-block" },
      { id: "far", code: "offset-out-of-range" },
    ]);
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
  });

  it("reports capabilities and closes", async () => {
    const e = make();
    await open(e);
    expect(await e.capabilities()).toMatchObject({ apiVersion: "1.0", engineVersion: ENGINE_VERSION });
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
    expect(EDGE_VERSION).toBe(edgeManifest.contentVersion);
  });
});

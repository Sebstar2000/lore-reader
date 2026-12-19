// SPDX-License-Identifier: AGPL-3.0-only
// The bundled embedding model runs in a worker thread: the server's event loop keeps turning while a
// book is embedded (checkpoint finding: an import froze the site for minutes), and grouping texts by
// length inside the worker does not change which vector belongs to which text.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AdapterTarget } from "../adapters/adapter.ts";
import { isAiError } from "../types.ts";
import { bundledEmbedder, bundledModel, defaultModelsDir, modelInstalled } from "./bundled.ts";

const requireModel = process.env["LORE_REQUIRE_EMBED_MODEL"] === "1";
const haveModel = modelInstalled(defaultModelsDir);
const target = {} as AdapterTarget;

function passages(n: number): string[] {
  const words = "the lamp was lit and the street lay quiet under a thin cold rain while someone walked".split(" ");
  let seed = 7;
  const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, () =>
    Array.from({ length: 20 + Math.floor(rnd() * 200) }, () => words[Math.floor(rnd() * words.length)]).join(" "),
  );
}

describe.runIf(haveModel || requireModel)("the bundled embedding model's worker", { tags: ["integration"] }, () => {
  it("keeps the event loop free while it embeds", { timeout: 120_000 }, async () => {
    const e = bundledEmbedder({ modelsDir: defaultModelsDir, threads: 2 });
    try {
      const texts = passages(24);
      const started = performance.now();
      let ticks = 0;
      const iv = setInterval(() => ticks++, 5);
      const r = await e.embed(target, { texts, inputType: "document" } as never, new AbortController().signal);
      clearInterval(iv);
      const elapsed = performance.now() - started;
      expect(r.vectors).toHaveLength(24);
      // On the main thread this was 0: no timer could fire until the whole request finished.
      expect(ticks).toBeGreaterThan(elapsed / 5 / 4);
    } finally {
      await e.close();
    }
  });

  it("returns each text's own vector, whatever order the worker ran them in", { timeout: 120_000 }, async () => {
    const e = bundledEmbedder({ modelsDir: defaultModelsDir, threads: 1 });
    try {
      const texts = passages(6);
      const all = await e.embed(target, { texts, inputType: "document" } as never, new AbortController().signal);
      for (const i of [0, 3, 5]) {
        const one = await e.embed(
          target,
          { texts: [texts[i]!], inputType: "document" } as never,
          new AbortController().signal,
        );
        const a = all.vectors[i]!;
        const b = one.vectors[0]!;
        let dot = 0;
        for (let k = 0; k < a.length; k++) dot += a[k]! * b[k]!;
        expect(dot).toBeGreaterThan(0.999);
      }
    } finally {
      await e.close();
    }
  });
});

// The worker's failure handling, with a stand-in worker (no model weights needed): every path settles
// each request once, and the next request gets a working worker.
describe("the bundled embedding model's worker failures", { tags: ["unit"] }, () => {
  // An installed-looking model directory: the parent only checks that the files exist.
  const fakeModels = mkdtempSync(path.join(tmpdir(), "lore-embed-"));
  for (const f of bundledModel.files) {
    const p = path.join(fakeModels, bundledModel.name, f.path);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, "{}");
  }
  afterAll(() => rmSync(fakeModels, { recursive: true, force: true }));
  const fake = (batchTimeoutMs = 10_000) =>
    bundledEmbedder({
      modelsDir: fakeModels,
      batchTimeoutMs,
      workerUrl: new URL("../../testing/fake-embed-worker.ts", import.meta.url),
    });
  const embed = (e: ReturnType<typeof fake>, texts: string[], signal = new AbortController().signal) =>
    e.embed(target, { texts, inputType: "document" } as never, signal);
  const failure = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (x: unknown) => x,
    );
    expect(isAiError(err)).toBe(true);
    return err as { code: string; transient: boolean };
  };

  it("a recoverable inference error is transient, and the same worker succeeds on the retry", async () => {
    const e = fake();
    try {
      expect(await failure(embed(e, ["fail-once"]))).toMatchObject({ code: "Unavailable", transient: true });
      expect((await embed(e, ["fail-once"])).vectors).toHaveLength(1);
    } finally {
      await e.close();
    }
  });

  it("a missing model is a permanent error", async () => {
    const e = fake();
    try {
      expect(await failure(embed(e, ["missing"]))).toMatchObject({ code: "Unavailable", transient: false });
    } finally {
      await e.close();
    }
  });

  it("a worker that exits mid-batch fails that batch as transient, and the next request gets a new worker", async () => {
    const e = fake();
    try {
      expect((await embed(e, ["before"])).vectors).toHaveLength(1);
      expect(await failure(embed(e, ["crash"]))).toMatchObject({ code: "Unavailable", transient: true });
      expect((await embed(e, ["after"])).vectors[0]![0]).toBe(5);
    } finally {
      await e.close();
    }
  });

  it("a worker that never answers is replaced at the deadline; later requests are not stuck behind it", async () => {
    const e = fake(300);
    try {
      const stuck = embed(e, ["hang"]);
      const next = embed(e, ["next"]);
      expect(await failure(stuck)).toMatchObject({ code: "Timeout", transient: true });
      expect((await next).vectors[0]![0]).toBe(4);
    } finally {
      await e.close();
    }
  });

  it("cancelling mid-batch settles the request at once and replaces the worker", async () => {
    const e = fake();
    try {
      const ac = new AbortController();
      const stuck = embed(e, ["hang"], ac.signal);
      await new Promise((r) => setTimeout(r, 100));
      ac.abort();
      expect(await failure(stuck)).toMatchObject({ code: "Timeout", transient: false });
      expect((await embed(e, ["again"])).vectors).toHaveLength(1);
    } finally {
      await e.close();
    }
  });

  it("closing fails a batch in flight, and a request after it starts a new worker", async () => {
    const e = fake();
    try {
      const stuck = failure(embed(e, ["hang"]));
      await new Promise((r) => setTimeout(r, 100));
      await e.close();
      expect(await stuck).toMatchObject({ code: "Timeout", transient: false });
      expect((await embed(e, ["again"])).vectors).toHaveLength(1);
    } finally {
      await e.close();
    }
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The bundled embedding model runs in a worker thread: the server's event loop keeps turning while a
// book is embedded (checkpoint finding: an import froze the site for minutes), and grouping texts by
// length inside the worker does not change which vector belongs to which text.
import { describe, expect, it } from "vitest";
import type { AdapterTarget } from "../adapters/adapter.ts";
import { bundledEmbedder, defaultModelsDir, modelInstalled } from "./bundled.ts";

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

  it(
    "fails a request that is waiting when the model is closed, and starts again after",
    { timeout: 120_000 },
    async () => {
      const e = bundledEmbedder({ modelsDir: defaultModelsDir, threads: 1 });
      const p = e.embed(target, { texts: passages(16), inputType: "document" } as never, new AbortController().signal);
      await e.close();
      await expect(p).rejects.toMatchObject({ name: "AiError" });
      const again = await e.embed(
        target,
        { texts: ["a short line"], inputType: "query" } as never,
        new AbortController().signal,
      );
      expect(again.vectors).toHaveLength(1);
      await e.close();
    },
  );
});

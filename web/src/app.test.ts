// SPDX-License-Identifier: AGPL-3.0-only
// Static checks on the app's sources.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { contrastRatio } from "@lore/engine";
import { describe, expect, it } from "vitest";

const src = import.meta.dirname;
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
const sources = files(src).filter((f) => /\.(svelte|ts|html|css)$/.test(f) && !f.endsWith(".test.ts"));

describe("web app sources", { tags: ["unit"] }, () => {
  it("registers no service worker: the web app is online-only (WEB-2, D16)", () => {
    expect(existsSync(path.join(src, "service-worker.ts"))).toBe(false);
    expect(existsSync(path.join(src, "service-worker"))).toBe(false);
    for (const f of sources) expect(readFileSync(f, "utf8"), f).not.toMatch(/serviceWorker\.register/);
  });

  it("never inserts HTML from a string (WEB-6, WEB-I5)", () => {
    for (const f of sources)
      expect(readFileSync(f, "utf8"), f).not.toMatch(/\{@html|innerHTML|outerHTML|insertAdjacentHTML/);
  });

  it("keeps nothing in durable browser storage yet (WEB-I4)", () => {
    for (const f of sources) expect(readFileSync(f, "utf8"), f).not.toMatch(/localStorage|indexedDB|document\.cookie/);
  });
});

/** Svelte templates with scripts, styles, comments and `{…}` expressions blanked out. */
function templateText(source: string): string {
  const t = source
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  let out = "";
  let depth = 0;
  for (const ch of t) {
    if (ch === "{") depth++;
    out += depth === 0 || ch === "\n" ? ch : " ";
    if (ch === "}") depth = Math.max(0, depth - 1);
  }
  return out;
}

describe("internationalisation and layout direction (WEB-54)", { tags: ["unit", "repo"] }, () => {
  it("templates hold no literal UI text: every string comes from the message table", () => {
    const found: string[] = [];
    for (const f of sources.filter((x) => x.endsWith(".svelte"))) {
      const t = templateText(readFileSync(f, "utf8"));
      for (const m of t.matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)) found.push(`${path.relative(src, f)}: ${m[1]!.trim()}`);
      for (const m of t.matchAll(/\s(aria-label|title|placeholder|alt|aria-description)="([^"]*[A-Za-z][^"]*)"/g)) {
        found.push(`${path.relative(src, f)}: ${m[1]}="${m[2]}"`);
      }
    }
    expect(found).toEqual([]);
  });

  it("styles use logical properties, so right-to-left layouts work", () => {
    const physical =
      /(^|[\s;{])((margin|padding|border)-(left|right)|left|right)\s*:|text-align:\s*(left|right)|float:\s*(left|right)/m;
    const found: string[] = [];
    for (const f of sources.filter((x) => /\.(svelte|css)$/.test(x))) {
      const text = readFileSync(f, "utf8");
      const styles = f.endsWith(".css")
        ? [text]
        : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]!);
      for (const css of styles) {
        for (const line of css.split("\n"))
          if (physical.test(line)) found.push(`${path.relative(src, f)}: ${line.trim()}`);
      }
    }
    expect(found).toEqual([]);
  });
});

describe("chrome contrast for every reader theme (WEB-52)", { tags: ["unit", "deterministic"] }, () => {
  const css = readFileSync(path.join(src, "app.css"), "utf8");
  const palettes = new Map<string, Record<string, string>>();
  const read = (body: string): Record<string, string> =>
    Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
  const root = /:root\s*\{([^}]*)\}/.exec(css)![1]!;
  const darkRoot = /prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css)![1]!;
  palettes.set("system light", read(root));
  palettes.set("system dark", read(darkRoot));
  for (const m of css.matchAll(/\[data-theme="([a-z-]+)"\]\s*\{([^}]*)\}/g)) palettes.set(m[1]!, read(m[2]!));

  it("has a palette for every reader theme", () => {
    expect([...palettes.keys()].sort()).toEqual(
      ["black", "contrast-dark", "contrast-light", "dark", "light", "sepia", "system dark", "system light"].sort(),
    );
  });

  for (const [name, p] of palettes) {
    it(`${name}: text, links, buttons, borders and focus rings meet WCAG AA`, () => {
      const fails: string[] = [];
      const need = (a: string, b: string, min: number): void => {
        const r = contrastRatio(p[a]!, p[b]!);
        if (r < min) fails.push(`${a} on ${b}: ${r.toFixed(2)} < ${min}`);
      };
      for (const bg of ["surface", "page"]) {
        need("text", bg, 4.5);
        need("muted", bg, 4.5);
        need("accent", bg, 4.5);
        need("danger", bg, 4.5);
        need("border", bg, 3);
        need("focus", bg, 3);
      }
      need("on-accent", "accent", 4.5);
      need("text", "accent-surface", 4.5);
      need("accent", "accent-surface", 4.5);
      need("danger", "danger-surface", 4.5);
      need("text", "danger-surface", 4.5);
      expect(fails).toEqual([]);
    });
  }
});

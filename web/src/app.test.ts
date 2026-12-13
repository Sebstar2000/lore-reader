// SPDX-License-Identifier: AGPL-3.0-only
// Static checks on the app's sources.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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

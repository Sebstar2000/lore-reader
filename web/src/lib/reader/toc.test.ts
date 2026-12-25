// SPDX-License-Identifier: AGPL-3.0-only
// The per-unit table of contents (philosophy-and-essays §4.1): entries under their section, folded when
// there are many, and a way to ask about one unit.
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "#lib/test-utils.ts";
import TocPanel, { foldUnitsOver, type TocEntry } from "./TocPanel.svelte";

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});

const entry = (id: string, label: string, units: number, extra: Partial<TocEntry> = {}): TocEntry => ({
  id,
  label,
  level: 1,
  apparatus: "",
  current: false,
  units: Array.from({ length: units }, (_, i) => ({
    id: `${id}-u${i + 1}`,
    label: String(i + 1),
    name: `Entry ${i + 1}`,
    sectionId: id,
    startSeq: i * 10,
  })),
  ...extra,
});

function toc(entries: TocEntry[]) {
  const calls = { onsection: vi.fn(), onunit: vi.fn(), onask: vi.fn(), onrecap: vi.fn() };
  const r = render(TocPanel, { entries, ...calls });
  cleanup.push(r.destroy);
  const button = (name: string): HTMLButtonElement =>
    [...r.container.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name,
    )!;
  return { c: r.container, button, ...calls };
}

describe("the table of contents by unit (§4.1)", { tags: ["unit"] }, () => {
  it("lists a book's entries under it, opens one, and asks about one", () => {
    const t = toc([entry("s1", "Book One", 3), entry("s2", "Book Two", 0)]);
    const list = t.c.querySelector("ol ol")!;
    expect(list.getAttribute("aria-label")).toBe("Parts");
    expect([...list.querySelectorAll(".unit")].map((b) => b.textContent.trim())).toEqual(["1", "2", "3"]);
    expect(t.c.querySelector("details")).toBeNull();
    list.querySelectorAll<HTMLButtonElement>(".unit")[1]!.click();
    expect(t.onunit).toHaveBeenCalledWith(expect.objectContaining({ sectionId: "s1", startSeq: 10 }));
    t.button("Ask about Entry 3").click();
    expect(t.onask).toHaveBeenCalledWith({ id: "s1-u3", name: "Entry 3" });
  });

  it("folds a long run of entries behind its count, open in the section being read", () => {
    const n = foldUnitsOver + 1;
    const t = toc([entry("s1", "Book One", n), entry("s2", "Book Two", n, { current: true })]);
    flushSync();
    const folds = [...t.c.querySelectorAll("details")];
    expect(folds.map((d) => d.open)).toEqual([false, true]);
    expect(folds[0]!.querySelector("summary")!.textContent).toBe(`${n} parts`);
  });

  it("asks about an essay from its own line, and offers nothing for a section that is no unit", () => {
    const t = toc([entry("s1", "Of Company", 0, { unitId: "u9" }), entry("s2", "Notes", 0)]);
    t.button("Ask about Of Company").click();
    expect(t.onask).toHaveBeenCalledWith({ id: "u9", name: "Of Company" });
    expect(t.c.querySelectorAll(".ask")).toHaveLength(1);
  });
});

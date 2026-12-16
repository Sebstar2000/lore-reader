// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
// Generated DOM (ENG-3, ENG-6 to ENG-14) and the offset mapping (ENG-I1, ENG-I2), on the edge-case book
// and the synthetic fixtures.
import type { Block } from "@lore/api";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HINTS, resolveHints } from "./hints.ts";
import { blockOffset, domPoint, renderedText, segments } from "./mapping.ts";
import { BLOCK_ATTR, directionOf, newRegistry, renderSection } from "./render.ts";
import { edgeBlocks, edgeManifest } from "./testing/edge-book.ts";
import type { ManifestSection } from "./types.ts";

const fixtures = path.resolve(import.meta.dirname, "../../fixtures/synthetic");

function render(blocks: Block[], sections: ManifestSection[], hints = DEFAULT_HINTS): HTMLElement {
  const root = document.createElement("main");
  const reg = newRegistry();
  for (const s of sections) {
    root.append(
      renderSection(
        document,
        s,
        blocks.filter((b) => b.sectionId === s.id),
        hints,
        reg,
        new Set(),
      ),
    );
  }
  document.body.replaceChildren(root);
  return root;
}

function books(): { name: string; blocks: Block[]; sections: ManifestSection[] }[] {
  const out = [{ name: "edge", blocks: edgeBlocks(), sections: edgeManifest.sections }];
  for (const dir of readdirSync(fixtures)) {
    let json: { sections: ManifestSection[]; blocks: Block[] };
    try {
      json = JSON.parse(readFileSync(path.join(fixtures, dir, "canonical.json"), "utf8"));
    } catch {
      continue;
    }
    out.push({ name: dir, blocks: json.blocks, sections: json.sections });
  }
  return out;
}

describe("generated DOM", { tags: ["unit"] }, () => {
  it.each(books())(
    "renders exactly each block's text in the mapping: $name (ENG-7, ENG-I2)",
    ({ blocks, sections }) => {
      const root = render(blocks, sections);
      const els = root.querySelectorAll(`[${BLOCK_ATTR}]`);
      expect(els.length).toBe(blocks.length);
      for (const b of blocks) {
        const el = root.querySelector(`[${BLOCK_ATTR}="${b.id}"]`)!;
        expect(renderedText(el)).toBe(b.text);
      }
    },
  );

  it.each(books())("round-trips every offset of every block: $name (ENG-I1)", ({ blocks, sections }) => {
    const root = render(blocks, sections);
    for (const b of blocks) {
      const el = root.querySelector(`[${BLOCK_ATTR}="${b.id}"]`)!;
      for (let o = 0; o <= b.text.length; o++) {
        for (const bias of ["start", "end"] as const) {
          const p = domPoint(el, o, bias);
          expect(blockOffset(el, p.node, p.offset)).toBe(o);
        }
      }
    }
  });

  it("never interprets a book string as markup (ENG-3)", () => {
    const root = render(edgeBlocks(), edgeManifest.sections);
    expect(root.querySelector("script, b")).toBeNull();
    expect(root.textContent).toContain("<script>alert(1)</script> & <b>not bold</b>");
    // Book URLs never reach an href.
    for (const a of root.querySelectorAll("a")) expect(a.getAttribute("href")).toBe("#");
  });

  it("renders every block type with its semantics (ENG-6)", () => {
    const root = render(edgeBlocks(), edgeManifest.sections);
    const el = (id: string): Element => root.querySelector(`[${BLOCK_ATTR}="${id}"]`)!;
    expect(el("b-h1").tagName).toMatch(/^H[2-6]$/);
    expect(el("b-p1").tagName).toBe("P");
    expect(el("b-q1").tagName).toBe("BLOCKQUOTE");
    expect(el("b-sep").getAttribute("role")).toBe("separator");
    expect(el("b-t1").tagName).toBe("TABLE");
    expect(el("b-t1").querySelectorAll("tr")).toHaveLength(3);
    expect(el("b-t1").querySelectorAll("th")).toHaveLength(3);
    expect(el("b-f1").tagName).toBe("FIGURE");
    expect(el("b-f1").querySelector("figcaption")?.textContent).toBe("The harbour wall at low tide.");
    expect(el("b-n1").getAttribute("role")).toBe("doc-endnote");
    expect(el("b-l1").classList.contains("lore-line")).toBe(true);
    expect(el("b-sp1").classList.contains("lore-speaker")).toBe(true);
    expect(el("b-st1").classList.contains("lore-stage")).toBe(true);
  });

  it("renders every mark (ENG-6)", () => {
    const root = render(edgeBlocks(), edgeManifest.sections);
    const p1 = root.querySelector(`[${BLOCK_ATTR}="b-p1"]`)!;
    expect(p1.querySelector("em")).not.toBeNull();
    expect(p1.querySelector("strong")).not.toBeNull();
    expect(p1.querySelector("a[role=doc-noteref]")?.textContent).toBe("1");
    const p3 = root.querySelector(`[${BLOCK_ATTR}="b-p3"]`)!;
    expect(p3.querySelector("[lang=he]")?.textContent).toBe("שלום");
    expect(p3.querySelector(".lore-smallcaps")?.textContent).toBe("Emoji");
    const p4 = root.querySelector(`[${BLOCK_ATTR}="b-p4"]`)!;
    expect(p4.querySelector("br")?.getAttribute("aria-hidden")).toBe("true");
    expect(p4.querySelector<HTMLElement>(".lore-pagebreak")?.dataset["page"]).toBe("12");
    // A link is one element even when an emphasis that starts inside it runs past its end.
    const links = p4.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]!.textContent).toBe("Second");
    expect([...p4.querySelectorAll("em")].map((e) => e.textContent).join("")).toBe("ond line aft");
  });

  it("keeps table text in order when cells are not in row order, and page breaks on a cell edge once (ENG-I2)", () => {
    const text = "a b c d";
    const block: Block = {
      id: "t",
      sectionId: "s",
      seq: 0,
      type: "table",
      text,
      marks: [{ kind: "pagebreak", start: 2, end: 2, value: "9" }],
      attrs: {
        table: {
          cells: [
            { row: 0, col: 0, start: 0, end: 1 },
            { row: 1, col: 0, start: 2, end: 3 },
            { row: 0, col: 1, start: 4, end: 5 },
            { row: 1, col: 1, start: 6, end: 7 },
          ],
        },
      },
    };
    const section = { id: "s", ordinal: 0, role: "body" as const, counts: true };
    const root = render([block], [section]);
    const el = root.querySelector(`[${BLOCK_ATTR}="t"]`)!;
    expect(renderedText(el)).toBe(text);
    const ordered = {
      ...block,
      attrs: {
        table: {
          cells: [...block.attrs.table!.cells]
            .sort((x, y) => x.row - y.row || x.col - y.col)
            .map((c, i) => ({ ...c, start: i * 2, end: i * 2 + 1 })),
        },
      },
    };
    const root2 = render([ordered], [section]);
    const el2 = root2.querySelector(`[${BLOCK_ATTR}="t"]`)!;
    expect(renderedText(el2)).toBe(text);
    expect(el2.querySelectorAll("td")).toHaveLength(4);
    expect(el2.querySelectorAll(".lore-pagebreak")).toHaveLength(1);
  });

  it("lays out verse: line numbers at the hinted interval, hidden from assistive technology (ENG-8)", () => {
    const blocks = edgeBlocks();
    const verse = edgeManifest.sections.filter((s) => s.id === "sec-verse");
    let root = render(blocks, verse);
    expect(root.querySelectorAll(".lore-line-number")).toHaveLength(0);
    root = render(blocks, verse, { ...DEFAULT_HINTS, "verse.lineNumbers": 2 });
    const nums = [...root.querySelectorAll(".lore-line-number")];
    // Line 2 is split in two parts: only the first part shows the number. Line 4 shows too.
    expect(nums.map((n) => n.textContent)).toEqual(["2", "4"]);
    for (const n of nums) expect(n.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector(`[${BLOCK_ATTR}="b-l2"]`)!.getAttribute("style")).toContain("--lore-indent: 1");
    expect(root.querySelector(`[${BLOCK_ATTR}="b-l3"]`)!.classList.contains("lore-line-continued")).toBe(true);
    expect(root.querySelectorAll(".lore-stanza")).toHaveLength(2);
    // Line numbers stay outside the mapping.
    expect(renderedText(root.querySelector(`[${BLOCK_ATTR}="b-l4"]`)!)).toBe("A second verse begins the night.");
  });

  it("groups speeches by speech id (ENG-9)", () => {
    const blocks = edgeBlocks();
    const root = render(
      blocks,
      edgeManifest.sections.filter((s) => s.id === "sec-scene"),
    );
    const speeches = [...root.querySelectorAll(".lore-speech")];
    expect(speeches).toHaveLength(2);
    expect(speeches[1]!.children).toHaveLength(3);
    expect(root.querySelector(`[${BLOCK_ATTR}="b-st1"]`)!.closest(".lore-speech")).toBeNull();
  });

  it("paints display nodes nowhere: segments skip line numbers (ENG-I3)", () => {
    const blocks = edgeBlocks();
    const root = render(blocks, edgeManifest.sections, { ...DEFAULT_HINTS, "verse.lineNumbers": 1 });
    const els = [...root.querySelectorAll(`[${BLOCK_ATTR}]`)];
    const segs = segments(els, { start: { blockId: "b-l1", offset: 4 }, end: { blockId: "b-l4", offset: 8 } });
    expect(segs.map((s) => s.node.data.slice(s.start, s.end)).join("|")).toBe(
      "lamps go out along the bay,|the boats come home,|and rest.|A second",
    );
  });

  it("marks table headers' scope, and keeps short stanzas whole (ENG-39, verse.keepStanzas)", () => {
    const root = render(edgeBlocks(), edgeManifest.sections);
    const scopes = [...root.querySelectorAll("th")].map((th) => th.getAttribute("scope"));
    expect(scopes).toEqual(["col", "col", "col"]);
    const stanzas = [...root.querySelectorAll(".lore-stanza")];
    expect(stanzas.length).toBeGreaterThan(1);
    expect(stanzas.every((g) => g.classList.contains("lore-stanza-keep"))).toBe(true);
    const tight = render(edgeBlocks(), edgeManifest.sections, { ...DEFAULT_HINTS, "verse.keepStanzas": 2 });
    const kept = [...tight.querySelectorAll(".lore-stanza")].map((g) => g.classList.contains("lore-stanza-keep"));
    expect(kept).toContain(false);
  });

  it("gives blocks in a right-to-left language their direction (ENG-39, WEB-54)", () => {
    expect(directionOf("en")).toBe("ltr");
    expect(directionOf("he")).toBe("rtl");
    expect(directionOf("ar-EG")).toBe("rtl");
    expect(directionOf("not a tag")).toBeUndefined();
    const blocks = edgeBlocks().map((b) => (b.id === "b-p1" ? { ...b, attrs: { ...b.attrs, lang: "he" } } : b));
    const root = render(blocks, edgeManifest.sections);
    const p = root.querySelector('[data-lore-block="b-p1"]')!;
    expect(p.getAttribute("lang")).toBe("he");
    expect(p.getAttribute("dir")).toBe("rtl");
    expect(root.querySelector('[data-lore-block="b-p2"]')!.hasAttribute("dir")).toBe(false);
  });

  it("ignores unknown hints with a warning (ENG-14)", () => {
    const warn = vi.fn();
    const h = resolveHints({ "verse.lineNumbers": 5, "poetry.meter": true, "script.layout": "sideways" }, warn);
    expect(h["verse.lineNumbers"]).toBe(5);
    expect(h["script.layout"]).toBe("auto");
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("no genre branches (ENG-I7)", { tags: ["unit", "repo"] }, () => {
  it("engine code never reads a profile or genre name", () => {
    const names = [
      "profile",
      "genre",
      "fiction",
      "poetry",
      "drama",
      "biography",
      "memoir",
      "history",
      "self-help",
      "true-crime",
      "science",
    ];
    const src = path.resolve(import.meta.dirname);
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("testing"),
    );
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const code = readFileSync(path.join(src, f), "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      for (const n of names) expect(code.toLowerCase(), `${f} mentions "${n}"`).not.toContain(n);
    }
  });
});

// SPDX-License-Identifier: MPL-2.0
// Generated DOM from canonical blocks (D-ENG-1, ENG-3, ENG-6 to ENG-14).
//
// Every book string becomes a text node or an attribute value set through the DOM; nothing from the book
// is ever parsed as markup (ENG-3). Each block's element carries `data-lore-block`; inside it, the text
// nodes that are not under a `data-lore-display` element spell exactly `block.text` (ENG-7, ENG-I2).
// Anything added only for display (line numbers, page labels, alt text standing in for a missing image)
// sits under `data-lore-display` and is outside the offset mapping. Rendering branches only on block
// types, attributes, marks and hints (ENG-14, ENG-I7).
import { type Block, directionOf, LANGUAGE_TAG, type Mark, type MarkKind } from "@lore/api";
import type { ResolvedHints } from "./hints.ts";
import type { ManifestSection } from "./types.ts";

export const BLOCK_ATTR = "data-lore-block";
export const SECTION_ATTR = "data-lore-section";
export const DISPLAY_ATTR = "data-lore-display";

/** What the engine remembers about the elements it made, without putting book strings into the DOM. */
export interface RenderRegistry {
  /** Internal link and note reference targets (block ids), and external link URLs, per anchor element. */
  links: WeakMap<Element, { kind: "internal" | "external" | "noteref"; value: string; blockId: string }>;
  /** Figures waiting for their asset, by element. */
  figures: { blockId: string; assetId: string; alt: string; holder: HTMLElement }[];
}

export function newRegistry(): RenderRegistry {
  return { links: new WeakMap(), figures: [] };
}

/** Nesting order for marks that start and end together: links outermost, then language, then styles. */
const KIND_RANK: Record<MarkKind, number> = {
  link: 0,
  noteref: 0,
  lang: 1,
  strong: 2,
  emphasis: 3,
  smallcaps: 4,
  linebreak: 9,
  pagebreak: 9,
};

const BCP47 = LANGUAGE_TAG;

export { directionOf };

/** Sets `lang`, and `dir` where it differs from the surrounding text, from a language tag. */
function setLang(el: HTMLElement, lang: string | null | undefined, outer: "ltr" | "rtl" | undefined): void {
  if (!lang || !BCP47.test(lang)) return;
  el.setAttribute("lang", lang);
  const dir = directionOf(lang);
  if (dir && dir !== (outer ?? "ltr")) el.setAttribute("dir", dir);
}

function display<T extends HTMLElement>(el: T, hidden: boolean): T {
  el.setAttribute(DISPLAY_ATTR, "");
  if (hidden) el.setAttribute("aria-hidden", "true");
  return el;
}

function markElement(doc: Document, m: Mark, block: Block, reg: RenderRegistry): HTMLElement {
  switch (m.kind) {
    case "emphasis":
      return doc.createElement("em");
    case "strong":
      return doc.createElement("strong");
    case "smallcaps": {
      const el = doc.createElement("span");
      el.className = "lore-smallcaps";
      return el;
    }
    case "lang": {
      const el = doc.createElement("span");
      setLang(el, m.value, directionOf(block.attrs.lang ?? doc.documentElement.lang));
      return el;
    }
    case "link":
    case "noteref": {
      // The anchor never carries the book's URL: the engine handles activation itself (ENG-13).
      const el = doc.createElement("a");
      el.setAttribute("href", "#");
      const value = m.value ?? "";
      if (m.kind === "noteref") {
        el.setAttribute("role", "doc-noteref");
        el.className = "lore-noteref";
        reg.links.set(el, { kind: "noteref", value, blockId: block.id });
      } else {
        const internal = !/^[a-z][a-z0-9+.-]*:/i.test(value);
        el.className = internal ? "lore-link" : "lore-link lore-link-external";
        reg.links.set(el, { kind: internal ? "internal" : "external", value, blockId: block.id });
      }
      return el;
    }
    default:
      return doc.createElement("span");
  }
}

/**
 * Appends `block.text[from, to)` with its marks to `parent`. Marks are nested as a tree: at every
 * boundary the open marks that still apply are kept and only the rest are closed and reopened, so a link
 * stays one element unless a mark that started before it ends inside it.
 */
export function buildInline(
  doc: Document,
  block: Block,
  from: number,
  to: number,
  parent: HTMLElement,
  reg: RenderRegistry,
): void {
  const ranged = block.marks
    .filter((m) => m.end > m.start && m.end > from && m.start < to)
    .sort((a, b) => a.start - b.start || b.end - a.end || KIND_RANK[a.kind] - KIND_RANK[b.kind]);
  // A zero-length mark on the boundary between two pieces (table cells) belongs to the later piece.
  const points = block.marks.filter(
    (m) => m.start === m.end && m.start >= from && (m.start < to || to === block.text.length),
  );
  const cuts = new Set<number>([from, to]);
  for (const m of ranged) {
    if (m.start > from) cuts.add(m.start);
    if (m.end < to) cuts.add(m.end);
  }
  for (const m of points) cuts.add(m.start);
  const bounds = [...cuts].sort((a, b) => a - b);

  const stack: { mark: Mark; el: HTMLElement }[] = [];
  const top = (): HTMLElement => stack.at(-1)?.el ?? parent;
  for (let i = 0; i < bounds.length; i++) {
    const at = bounds[i]!;
    const next = bounds[i + 1];
    const wanted = next === undefined ? [] : ranged.filter((m) => m.start <= at && m.end >= next);
    let keep = 0;
    while (keep < stack.length && keep < wanted.length && stack[keep]!.mark === wanted[keep]) keep++;
    stack.length = keep;
    // Zero-length marks sit between the marks that end here and those that start here.
    for (const p of points) {
      if (p.start !== at) continue;
      if (p.kind === "linebreak") top().append(display(doc.createElement("br"), true));
      else if (p.kind === "pagebreak") {
        const el = display(doc.createElement("span"), true);
        el.className = "lore-pagebreak";
        if (p.value) el.dataset["page"] = p.value;
        top().append(el);
      }
    }
    if (next === undefined) break;
    for (const m of wanted.slice(keep)) {
      const el = markElement(doc, m, block, reg);
      top().append(el);
      stack.push({ mark: m, el });
    }
    if (next > at) top().append(doc.createTextNode(block.text.slice(at, next)));
  }
}

function headingLevel(section: ManifestSection): number {
  return Math.min(6, Math.max(2, (section.level ?? 1) + 1));
}

function tableBlock(doc: Document, block: Block, reg: RenderRegistry): HTMLElement {
  const table = doc.createElement("table");
  const body = doc.createElement("tbody");
  table.append(body);
  const cells = [...(block.attrs.table?.cells ?? [])].sort((a, b) => a.start - b.start);
  const ordered = cells.every(
    (c, i) =>
      c.start >= 0 &&
      c.end >= c.start &&
      c.end <= block.text.length &&
      (i === 0 ||
        (c.start >= cells[i - 1]!.end &&
          (c.row > cells[i - 1]!.row || (c.row === cells[i - 1]!.row && c.col > cells[i - 1]!.col)))),
  );
  if (!cells.length || !ordered) {
    // Cells that do not tile the text in reading order: show the text in one cell rather than lose any.
    const tr = doc.createElement("tr");
    const td = doc.createElement("td");
    buildInline(doc, block, 0, block.text.length, td, reg);
    tr.append(td);
    body.append(tr);
    return table;
  }
  const rows = new Map<number, HTMLTableRowElement>();
  let pos = 0;
  cells.forEach((c, i) => {
    let tr = rows.get(c.row);
    if (!tr) {
      tr = doc.createElement("tr");
      rows.set(c.row, tr);
      body.append(tr);
    }
    const cell = doc.createElement(c.header ? "th" : "td");
    // A header in the first row heads its column; any other heads its row (ENG-39).
    if (c.header) cell.setAttribute("scope", c.row === cells[0]!.row ? "col" : "row");
    // Text before the first cell joins it; text between cells (the joining space) ends the earlier cell.
    const end = i + 1 < cells.length ? cells[i + 1]!.start : block.text.length;
    buildInline(doc, block, pos, end, cell, reg);
    pos = end;
    tr.append(cell);
  });
  return table;
}

function figureBlock(doc: Document, block: Block, reg: RenderRegistry): HTMLElement {
  const fig = doc.createElement("figure");
  const asset = block.attrs.figure;
  if (asset) {
    // The button is the zoom control (ENG-10); its name comes from the image's alt text.
    const holder = display(doc.createElement("button"), false);
    holder.type = "button";
    holder.className = "lore-figure-image";
    holder.dataset["asset"] = asset;
    fig.append(holder);
    reg.figures.push({ blockId: block.id, assetId: asset, alt: block.attrs.alt ?? "", holder });
  }
  if (block.text) {
    const cap = doc.createElement("figcaption");
    buildInline(doc, block, 0, block.text.length, cap, reg);
    fig.append(cap);
  }
  return fig;
}

export function renderBlock(
  doc: Document,
  block: Block,
  section: ManifestSection,
  hints: ResolvedHints,
  reg: RenderRegistry,
): HTMLElement {
  let el: HTMLElement;
  switch (block.type) {
    case "heading":
      el = doc.createElement(`h${headingLevel(section)}`);
      break;
    case "paragraph":
      el = doc.createElement("p");
      break;
    case "quote":
      el = doc.createElement("blockquote");
      break;
    case "line": {
      el = doc.createElement("div");
      el.className = "lore-line";
      const indent = hints["verse.preserveIndent"] ? Math.max(0, Math.min(12, block.attrs.indent ?? 0)) : 0;
      if (indent) el.style.setProperty("--lore-indent", String(indent));
      if ((block.attrs.splitPart ?? 1) > 1) el.classList.add("lore-line-continued");
      const every = hints["verse.lineNumbers"];
      const n = block.attrs.lineNumber;
      const continued = (block.attrs.splitPart ?? 1) > 1;
      if (typeof every === "number" && n !== undefined && n % every === 0 && !continued) {
        const num = display(doc.createElement("span"), true);
        num.className = "lore-line-number";
        num.textContent = String(n);
        el.append(num);
      }
      break;
    }
    case "speaker":
      el = doc.createElement("p");
      el.className = "lore-speaker";
      break;
    case "stage":
      el = doc.createElement("p");
      el.className = "lore-stage";
      break;
    case "note":
      el = doc.createElement("aside");
      el.setAttribute("role", section.role === "notes" || section.role === "back" ? "doc-endnote" : "doc-footnote");
      el.className = "lore-note";
      break;
    case "separator":
      el = doc.createElement("div");
      el.setAttribute("role", "separator");
      el.className = "lore-separator";
      break;
    case "figure":
      el = figureBlock(doc, block, reg);
      break;
    case "table":
      el = tableBlock(doc, block, reg);
      break;
    default:
      // A block type this engine does not know (a newer content version): its text still shows.
      el = doc.createElement("p");
  }
  el.setAttribute(BLOCK_ATTR, block.id);
  setLang(el, block.attrs.lang, directionOf(doc.documentElement.lang));
  if (block.type !== "figure" && block.type !== "table" && block.text) {
    buildInline(doc, block, 0, block.text.length, el, reg);
  }
  return el;
}

export function renderSection(
  doc: Document,
  section: ManifestSection,
  blocks: Block[],
  hints: ResolvedHints,
  reg: RenderRegistry,
  unitStartSeqs: ReadonlySet<number>,
): HTMLElement {
  const el = doc.createElement("section");
  el.setAttribute(SECTION_ATTR, section.id);
  const role = ["front", "body", "part", "back", "notes"].includes(section.role) ? section.role : "body";
  el.className = `lore-section lore-role-${role}`;
  if (section.title) el.setAttribute("aria-label", section.title);
  // Speeches group a speaker label with its lines and directions (ENG-9); stanzas group verse lines
  // (ENG-8). Wrappers hold no text, so they do not touch the offset mapping.
  let speech: { key: string; el: HTMLElement } | undefined;
  let stanza: { key: string; el: HTMLElement; parent: HTMLElement } | undefined;
  const stanzas: HTMLElement[] = [];
  for (const block of blocks) {
    const b = renderBlock(doc, block, section, hints, reg);
    if (unitStartSeqs.has(block.seq)) b.classList.add("lore-unit-start");
    const sp = block.attrs.speechId;
    if (sp !== speech?.key) {
      stanza = undefined;
      speech = undefined;
      if (sp !== undefined) {
        const g = doc.createElement("div");
        g.className = "lore-speech";
        g.setAttribute("role", "group");
        el.append(g);
        speech = { key: sp, el: g };
      }
    }
    const container = speech?.el ?? el;
    if (block.type === "line") {
      const key = block.attrs.stanzaId ?? "";
      if (!stanza || stanza.key !== key || stanza.parent !== container) {
        const g = doc.createElement("div");
        g.className = "lore-stanza";
        container.append(g);
        stanzas.push(g);
        stanza = { key, el: g, parent: container };
      }
      stanza.el.append(b);
    } else {
      stanza = undefined;
      container.append(b);
    }
  }
  // Stanzas of up to `verse.keepStanzas` lines are kept on one page; longer ones break between lines.
  const keep = hints["verse.keepStanzas"];
  for (const g of stanzas) if (g.childElementCount <= keep) g.classList.add("lore-stanza-keep");
  return el;
}

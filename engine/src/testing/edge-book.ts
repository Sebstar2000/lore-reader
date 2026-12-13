// SPDX-License-Identifier: MPL-2.0
// A synthetic edge-case book for engine tests (reading-engine §10): every block type and mark, surrogate
// pairs, combining marks, a right-to-left language mark, markup-like strings, a wide table, a figure, a
// footnote, internal and external links, verse with split lines and line numbers, and a scene with
// speeches. Written for the project; invented text only (CC0-1.0, like fixtures/synthetic).
import type { Block, Mark } from "@lore/api";
import type { EngineManifest, SectionPayload } from "../types.ts";

export const EDGE_VERSION = "cv-edge-0001";

type Draft = Omit<Block, "seq" | "sectionId" | "marks" | "attrs"> & { marks?: Mark[]; attrs?: Block["attrs"] };

const sections: { id: string; role: EngineManifest["sections"][number]["role"]; title: string; blocks: Draft[] }[] = [
  {
    id: "sec-prose",
    role: "body",
    title: "The Harbour",
    blocks: [
      { id: "b-h1", type: "heading", text: "The Harbour" },
      {
        id: "b-p1",
        type: "paragraph",
        text: "Wenna crossed the quay at dusk, counting the lanterns as she went.1",
        marks: [
          { kind: "emphasis", start: 6, end: 13 },
          { kind: "strong", start: 10, end: 22 },
          { kind: "noteref", start: 66, end: 67, value: "b-n1" },
        ],
      },
      {
        id: "b-p2",
        type: "paragraph",
        text: "A sign read <script>alert(1)</script> & <b>not bold</b>; she laughed.",
      },
      {
        id: "b-p3",
        type: "paragraph",
        text: "Emoji 😀 and 𝔄 and café sit beside שלום in one line.",
        marks: [
          { kind: "lang", start: 37, end: 41, value: "he" },
          { kind: "smallcaps", start: 0, end: 5 },
        ],
      },
      {
        id: "b-p4",
        type: "paragraph",
        text: "First line of the letter.Second line after a break, page twelve here.",
        marks: [
          { kind: "linebreak", start: 25, end: 25 },
          { kind: "pagebreak", start: 51, end: 51, value: "12" },
          { kind: "link", start: 25, end: 31, value: "b-l1" },
          { kind: "link", start: 57, end: 63, value: "https://example.org/never-fetched" },
          { kind: "emphasis", start: 28, end: 40 },
        ],
      },
      { id: "b-sep", type: "separator", text: "" },
      { id: "b-q1", type: "quote", text: "Keep the light, and the light keeps you." },
      {
        id: "b-t1",
        type: "table",
        text: "Tide Hour Height Morning 6 3.2 Evening 18 2.9",
        attrs: {
          table: {
            cells: [
              { row: 0, col: 0, start: 0, end: 4, header: true },
              { row: 0, col: 1, start: 5, end: 9, header: true },
              { row: 0, col: 2, start: 10, end: 16, header: true },
              { row: 1, col: 0, start: 17, end: 24 },
              { row: 1, col: 1, start: 25, end: 26 },
              { row: 1, col: 2, start: 27, end: 30 },
              { row: 2, col: 0, start: 31, end: 38 },
              { row: 2, col: 1, start: 39, end: 41 },
              { row: 2, col: 2, start: 42, end: 45 },
            ],
          },
        },
      },
      {
        id: "b-f1",
        type: "figure",
        text: "The harbour wall at low tide.",
        attrs: { figure: "asset-1", alt: "A stone wall" },
      },
      { id: "b-f2", type: "figure", text: "", attrs: { figure: "asset-missing", alt: "A lighthouse" } },
    ],
  },
  {
    id: "sec-verse",
    role: "body",
    title: "Song of the Lamps",
    blocks: [
      { id: "b-l1", type: "line", text: "The lamps go out along the bay,", attrs: { stanzaId: "s1", lineNumber: 1 } },
      { id: "b-l2", type: "line", text: "the boats come home,", attrs: { stanzaId: "s1", lineNumber: 2, indent: 1 } },
      { id: "b-l3", type: "line", text: "and rest.", attrs: { stanzaId: "s1", lineNumber: 2, splitPart: 2 } },
      { id: "b-l4", type: "line", text: "A second verse begins the night.", attrs: { stanzaId: "s2", lineNumber: 3 } },
      { id: "b-l5", type: "line", text: "It ends at dawn.", attrs: { stanzaId: "s2", lineNumber: 4 } },
    ],
  },
  {
    id: "sec-scene",
    role: "body",
    title: "A Scene at the Quay",
    blocks: [
      { id: "b-st1", type: "stage", text: "Night. A quay. Enter Wenna and Torvald." },
      { id: "b-sp1", type: "speaker", text: "Wenna", attrs: { speechId: "sp1", speaker: "Wenna" } },
      { id: "b-sp1t", type: "paragraph", text: "You kept the lamp lit.", attrs: { speechId: "sp1" } },
      { id: "b-sp2", type: "speaker", text: "Torvald", attrs: { speechId: "sp2", speaker: "Torvald" } },
      { id: "b-sp2s", type: "stage", text: "turning away", attrs: { speechId: "sp2" } },
      { id: "b-sp2t", type: "paragraph", text: "Someone had to.", attrs: { speechId: "sp2" } },
    ],
  },
  {
    id: "sec-notes",
    role: "notes",
    title: "Notes",
    blocks: [
      {
        id: "b-n1",
        type: "note",
        text: "1. Forty lanterns, by her count.",
        attrs: { note: { label: "1", refs: ["b-p1"] } },
      },
    ],
  },
];

let seq = 0;
const payloads = new Map<string, SectionPayload>();
for (const s of sections) {
  payloads.set(s.id, {
    contentVersion: EDGE_VERSION,
    section: { id: s.id },
    blocks: s.blocks.map((d) => ({ ...d, seq: seq++, sectionId: s.id, marks: d.marks ?? [], attrs: d.attrs ?? {} })),
  });
}

export const edgeManifest: EngineManifest = {
  contentVersion: EDGE_VERSION,
  sections: sections.map((s, i) => ({ id: s.id, ordinal: i, role: s.role, counts: s.role === "body", title: s.title })),
};

/** A deep copy of one section's payload, so tests can tamper with it. */
export function edgeSection(id: string): SectionPayload {
  return structuredClone(payloads.get(id)!);
}

export function edgeBlocks(): Block[] {
  return sections.flatMap((s) => edgeSection(s.id).blocks);
}

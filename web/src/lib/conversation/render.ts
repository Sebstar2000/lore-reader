// SPDX-License-Identifier: AGPL-3.0-only
// How a reply is laid out (WEB-6, WEB-29, WEB-32): paragraphs of text with emphasis, citation markers the
// reader can open, and labelled spans (a verified quotation, a paraphrase the quote check relabelled,
// outside knowledge with its date). Labels come from the server as offsets into the released text; the
// text is always set as text, never as HTML (WEB-I5).
import { parseInline, type Inline } from "#lib/markdown.ts";
import type { Label } from "./client.ts";

export type Piece =
  | { kind: "text"; inline: Inline[] }
  | { kind: "cite"; handle: number }
  | { kind: "span"; label: Label; children: Piece[] };

type Token = { kind: "text"; text: string } | { kind: "cite"; handle: number } | { kind: "break" };

function tokens(text: string): Token[] {
  const out: Token[] = [];
  const re = /\[(\d{1,4})\]|\n{2,}/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    out.push(m[1] ? { kind: "cite", handle: Number(m[1]) } : { kind: "break" });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

const piece = (t: Exclude<Token, { kind: "break" }>): Piece =>
  t.kind === "cite" ? t : { kind: "text", inline: parseInline(t.text.replace(/\n/g, " ")) };

/** Paragraphs of pieces for a reply's text and labels. Overlapping or out-of-range labels are ignored. */
export function layout(text: string, labels: readonly Label[]): Piece[][] {
  const spans = [...labels]
    .filter((l) => l.from >= 0 && l.to <= text.length && l.from < l.to)
    .sort((a, b) => a.from - b.from)
    .filter((l, i, all) => i === 0 || l.from >= all[i - 1]!.to);
  const paras: Piece[][] = [[]];
  const add = (p: Piece): void => void paras.at(-1)!.push(p);
  let at = 0;
  const plain = (s: string): void => {
    for (const t of tokens(s)) {
      if (t.kind === "break") paras.push([]);
      else add(piece(t));
    }
  };
  for (const l of spans) {
    plain(text.slice(at, l.from));
    let children: Piece[] = [];
    for (const t of tokens(text.slice(l.from, l.to))) {
      if (t.kind === "break") {
        if (children.length) add({ kind: "span", label: l, children });
        children = [];
        paras.push([]);
      } else children.push(piece(t));
    }
    if (children.length) add({ kind: "span", label: l, children });
    at = l.to;
  }
  plain(text.slice(at));
  return paras.filter((p) => p.length > 0);
}

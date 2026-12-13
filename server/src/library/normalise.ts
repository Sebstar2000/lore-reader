// SPDX-License-Identifier: AGPL-3.0-only
// Block text normalisation (LIB-10, data model §2). Text is built raw, with marks at raw offsets, then
// normalised once: whitespace runs collapse to one space, the ends are trimmed, soft hyphens and
// zero-width spaces are removed, and the result is Unicode NFC. Joiners that carry meaning (ZWJ, ZWNJ)
// and no-break spaces are kept; quotation marks and spelling are never touched (D07).
//
// A change to these rules shifts offsets, so it is a new content version: bump NORMALISATION_VERSION.
import type { Mark, MarkKind } from "@lore/api";

export const NORMALISATION_VERSION = 1;

const COLLAPSE = /[\t\n\v\f\r \u2028\u2029]/;
const REMOVE = /[\u00ad\u200b\ufeff]/;

/** Normalise a plain string (no marks). */
export function normaliseText(raw: string): string {
  return normaliseWithMap(raw).text;
}

/** Normalised text plus a function from raw offsets (0..raw.length) to normalised offsets. */
export function normaliseWithMap(raw: string): { text: string; map: (rawOffset: number) => number } {
  const out: string[] = [];
  const pos = new Int32Array(raw.length + 1);
  let len = 0;
  let pendingSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (COLLAPSE.test(ch)) {
      if (len > 0) pendingSpace = true;
      pos[i] = len + (pendingSpace ? 1 : 0);
      continue;
    }
    if (REMOVE.test(ch)) {
      pos[i] = len + (pendingSpace ? 1 : 0);
      continue;
    }
    if (pendingSpace) {
      out.push(" ");
      len++;
      pendingSpace = false;
    }
    pos[i] = len;
    out.push(ch);
    len++;
  }
  pos[raw.length] = len;
  const collapsed = out.join("");
  const nfc = collapsed.normalize("NFC");
  const clamp = (n: number): number => Math.min(n, len);
  if (nfc === collapsed) return { text: nfc, map: (o) => clamp(pos[o]!) };
  return { text: nfc, map: (o) => collapsed.slice(0, clamp(pos[o]!)).normalize("NFC").length };
}

export interface OpenMark {
  kind: MarkKind;
  start: number;
  value?: string;
}

/**
 * Builds one block's text and marks from inline content. Marks are recorded at raw offsets and mapped
 * through normalisation in `finish`. Empty marks are dropped, except the zero-length kinds.
 */
export class TextBuilder {
  private raw = "";
  private readonly marks: { kind: MarkKind; start: number; end: number; value?: string }[] = [];
  private readonly open: OpenMark[] = [];

  get length(): number {
    return this.raw.length;
  }

  /** True when the block has visible text so far. */
  hasText(): boolean {
    return /[^\t\n\v\f\r \u2028\u2029\u00ad\u200b\ufeff]/.test(this.raw);
  }

  append(text: string): void {
    this.raw += text;
  }

  openMark(kind: MarkKind, value?: string): OpenMark {
    const m: OpenMark =
      value === undefined ? { kind, start: this.raw.length } : { kind, start: this.raw.length, value };
    this.open.push(m);
    return m;
  }

  closeMark(m: OpenMark): void {
    const i = this.open.indexOf(m);
    if (i < 0) return;
    this.open.splice(i, 1);
    this.marks.push({ ...m, end: this.raw.length });
  }

  /** A zero-length mark (linebreak, pagebreak) at the current position. */
  point(kind: "linebreak" | "pagebreak", value?: string): void {
    const at = this.raw.length;
    this.marks.push(value === undefined ? { kind, start: at, end: at } : { kind, start: at, end: at, value });
  }

  finish(): { text: string; marks: Mark[] } {
    for (const m of [...this.open]) this.closeMark(m);
    const { text, map } = normaliseWithMap(this.raw);
    const marks: Mark[] = [];
    for (const m of this.marks) {
      let start = map(m.start);
      const end = map(m.end);
      const zero = m.kind === "linebreak" || m.kind === "pagebreak";
      if (zero) {
        // A break sits before the next character: skip the collapsed space that stands for it.
        if (text[start] === " ") start++;
        if (m.kind === "linebreak" && (start === 0 || start >= text.length)) continue;
        marks.push(
          m.value === undefined
            ? { kind: m.kind, start, end: start }
            : { kind: m.kind, start, end: start, value: m.value },
        );
        continue;
      }
      // Trim spaces off the mark's ends.
      while (start < end && text[start] === " ") start++;
      let e = end;
      while (e > start && text[e - 1] === " ") e--;
      if (e <= start) continue;
      marks.push(
        m.value === undefined ? { kind: m.kind, start, end: e } : { kind: m.kind, start, end: e, value: m.value },
      );
    }
    marks.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind));
    return { text, marks };
  }
}

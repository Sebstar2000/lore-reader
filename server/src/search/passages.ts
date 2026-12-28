// SPDX-License-Identifier: AGPL-3.0-only
// Passage building (ING-38, ING-39): deterministic runs of contiguous blocks inside one counting section.
// Passages are sized to the embedding model's input limit (512 tokens for the bundled model) by
// characters, so the same text always gives the same passages whichever model embeds them: at most
// 1,800 characters (about 400 English tokens, leaving room for the title line), aiming for 600 to 1,200.
// A passage never splits a speech, a stanza or a short unit, never runs across a unit boundary, and
// prefers to end at a separator, a heading or a unit boundary. A single block longer than the limit is a
// passage of its own; the model reads its first 512 tokens.
//
// Only counting sections (body and part) give passages: apparatus is not a source of book knowledge
// (B6). The embedded text adds only the section and unit titles (ING-39).
import type { Block } from "@lore/api";
import { createHash } from "node:crypto";
import type { Manifest } from "../library/text.ts";

export const passageLimits = { maxChars: 1800, softChars: 1200, minChars: 600 } as const;

export interface BuiltPassage {
  id: string;
  sectionId: string;
  startSeq: number;
  endSeq: number;
  startBlockId: string;
  endBlockId: string;
  /** The text that is embedded: titles, then the blocks' text. */
  embedText: string;
  textHash: string;
}

/** A passage's id derives from its first and last block ids (ING-38). */
export function passageId(startBlockId: string, endBlockId: string): string {
  return `${startBlockId}~${endBlockId}`;
}

export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

interface Atom {
  blocks: Block[];
  chars: number;
  unitId: string | undefined;
  /** A separator or heading comes right before or at the start of this atom: a good place to break. */
  breakBefore: boolean;
}

/** Blocks that must stay together: a speech, a stanza, then short units (ING-38). */
function atoms(blocks: Block[]): Atom[] {
  const out: Atom[] = [];
  let pendingBreak = false;
  const groupKey = (b: Block): string | undefined =>
    b.attrs.speechId ? `speech:${b.attrs.speechId}` : b.attrs.stanzaId ? `stanza:${b.attrs.stanzaId}` : undefined;
  for (const b of blocks) {
    if (b.type === "separator") {
      pendingBreak = true;
      continue;
    }
    if (!b.text.trim()) continue;
    const last = out[out.length - 1];
    const key = groupKey(b);
    if (last && key && key === groupKey(last.blocks[last.blocks.length - 1]!) && last.unitId === b.unitId) {
      last.blocks.push(b);
      last.chars += b.text.length + 1;
      continue;
    }
    out.push({
      blocks: [b],
      chars: b.text.length + 1,
      unitId: b.unitId,
      breakBefore: pendingBreak || b.type === "heading",
    });
    pendingBreak = false;
  }
  // A short unit (a poem, a letter) is one atom when it fits.
  const unitChars = new Map<string, number>();
  for (const a of out) if (a.unitId) unitChars.set(a.unitId, (unitChars.get(a.unitId) ?? 0) + a.chars);
  const merged: Atom[] = [];
  for (const a of out) {
    const last = merged[merged.length - 1];
    if (last && a.unitId && last.unitId === a.unitId) {
      if (unitChars.get(a.unitId)! <= passageLimits.maxChars) {
        last.blocks.push(...a.blocks);
        last.chars += a.chars;
        continue;
      }
    }
    merged.push({ ...a, blocks: [...a.blocks] });
  }
  return merged;
}

/** The parts of a text manifest that passages are built from. */
export interface PassageSource {
  sections: Pick<Manifest["sections"][number], "id" | "counts" | "title">[];
  units: Pick<Manifest["units"][number], "id" | "label">[];
}

export function buildPassages(manifest: PassageSource, sectionBlocks: (sectionId: string) => Block[]): BuiltPassage[] {
  const unitLabel = new Map(manifest.units.map((u) => [u.id, u.label]));
  const out: BuiltPassage[] = [];
  for (const section of manifest.sections) {
    if (!section.counts) continue;
    const list = atoms(sectionBlocks(section.id));
    let cur: Atom[] = [];
    let chars = 0;
    const flush = (): void => {
      if (cur.length === 0) return;
      const blocks = cur.flatMap((a) => a.blocks);
      const first = blocks[0]!;
      const last = blocks[blocks.length - 1]!;
      const titles = [section.title, cur[0]!.unitId ? unitLabel.get(cur[0]!.unitId) : null].filter(
        (t): t is string => !!t && t.trim().length > 0,
      );
      const body = blocks.map((b) => b.text).join("\n");
      const embedText = titles.length ? `${[...new Set(titles)].join(" / ")}\n${body}` : body;
      out.push({
        id: passageId(first.id, last.id),
        sectionId: section.id,
        startSeq: first.seq,
        endSeq: last.seq,
        startBlockId: first.id,
        endBlockId: last.id,
        embedText,
        textHash: textHash(embedText),
      });
      cur = [];
      chars = 0;
    };
    for (const a of list) {
      const unitChange = cur.length > 0 && cur[cur.length - 1]!.unitId !== a.unitId;
      const wouldOverflow = chars + a.chars > passageLimits.maxChars;
      const goodBreak = a.breakBefore && chars >= passageLimits.minChars;
      const fullEnough = chars >= passageLimits.softChars;
      if (cur.length > 0 && (unitChange || wouldOverflow || goodBreak || fullEnough)) flush();
      cur.push(a);
      chars += a.chars;
    }
    flush();
  }
  return out;
}

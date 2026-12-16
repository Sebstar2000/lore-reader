// SPDX-License-Identifier: AGPL-3.0-only
// Lexical block scoring for the bounded data layer (BND-35, BND-39): BM25 over the counting blocks of
// one content version, built once per TextView. The index itself is unbounded; only the layer reads it,
// and the layer scores only blocks inside a Boundary. The block the boundary falls inside is scored on
// its clipped text, so text past the point never influences what is chosen.
import type { TextView } from "./view.ts";

const stop = new Set(
  (
    "about above after again against also among and any are because been before being below between both but " +
    "can could did does doing done down during each else ever every few for from further had has have having " +
    "her here hers herself him himself his how into its itself just like more most much must nor not now off once " +
    "only other ought our ours out over own said same say says shall she should some such than that the their " +
    "theirs them then there these they this those through too under until upon very was were what when where " +
    "which while who whom whose why will with would yet you your yours tell know think book happen happens " +
    "happened thing things"
  ).split(" "),
);

/** Lower-cased words of three or more letters, minus function words (any script with letters). */
export function lexicalTerms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !stop.has(w));
}

interface Doc {
  seq: number;
  len: number;
  tf: Map<string, number>;
}

const k1 = 1.2;
const bParam = 0.75;

export class LexicalIndex {
  private readonly docs = new Map<number, Doc>();
  private readonly postings = new Map<string, number[]>();
  private readonly avgLen: number;

  constructor(v: TextView) {
    let total = 0;
    for (const blk of v.blocks) {
      if (!v.counts(blk.seq) || !blk.text.trim()) continue;
      const d = docOf(blk.seq, blk.text);
      if (d.len === 0) continue;
      this.docs.set(blk.seq, d);
      total += d.len;
      for (const t of d.tf.keys()) {
        let p = this.postings.get(t);
        if (!p) this.postings.set(t, (p = []));
        p.push(blk.seq);
      }
    }
    this.avgLen = this.docs.size ? total / this.docs.size : 1;
  }

  /**
   * Scores blocks for a query. `allowed` says whether a block is in bounds; `clipped` gives the in-bounds
   * text of the one block the boundary cuts (scored on that text alone). Document frequencies are the
   * book's, so a score never reveals where else a word occurs.
   */
  score(
    query: string,
    allowed: (seq: number) => boolean,
    clipped?: { seq: number; text: string },
  ): { seq: number; score: number }[] {
    const terms = [...new Set(lexicalTerms(query))];
    if (terms.length === 0) return [];
    const n = this.docs.size || 1;
    const scores = new Map<number, number>();
    const cut = clipped ? docOf(clipped.seq, clipped.text) : null;
    for (const t of terms) {
      const post = this.postings.get(t);
      if (!post) continue;
      const idf = Math.log(1 + (n - post.length + 0.5) / (post.length + 0.5));
      for (const seq of post) {
        if (!allowed(seq)) continue;
        const d = cut && cut.seq === seq ? cut : this.docs.get(seq)!;
        const f = d.tf.get(t) ?? 0;
        if (f === 0) continue;
        const s = (idf * f * (k1 + 1)) / (f + k1 * (1 - bParam + (bParam * d.len) / this.avgLen));
        scores.set(seq, (scores.get(seq) ?? 0) + s);
      }
    }
    return [...scores].map(([seq, score]) => ({ seq, score })).sort((a, b) => b.score - a.score || a.seq - b.seq);
  }
}

function docOf(seq: number, text: string): Doc {
  const tf = new Map<string, number>();
  const words = lexicalTerms(text);
  for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
  return { seq, len: words.length, tf };
}

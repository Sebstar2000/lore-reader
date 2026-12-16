// SPDX-License-Identifier: AGPL-3.0-only
// A BERT WordPiece tokenizer (uncased, accents stripped), enough for the bundled embedding model. It
// reads the vocabulary from the model's tokenizer.json, so counts are exact for that model (AI-15).

export interface WordPiece {
  /** Token ids for `text`, without [CLS] and [SEP]. */
  encode(text: string): number[];
  readonly cls: number;
  readonly sep: number;
}

function isPunctuation(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126))
    return true;
  return /\p{P}/u.test(ch);
}

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f)
  );
}

/** BertNormalizer (clean text, CJK spacing, lowercase, strip accents) then BertPreTokenizer. */
export function basicTokens(text: string): string[] {
  let s = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0 || cp === 0xfffd) continue;
    if (/\s/u.test(ch)) s += " ";
    else if (/\p{C}/u.test(ch)) continue;
    else if (isCjk(cp)) s += ` ${ch} `;
    else s += ch;
  }
  s = s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "");
  const out: string[] = [];
  for (const word of s.split(" ")) {
    let cur = "";
    for (const ch of word) {
      if (isPunctuation(ch)) {
        if (cur) out.push(cur);
        out.push(ch);
        cur = "";
      } else cur += ch;
    }
    if (cur) out.push(cur);
  }
  return out;
}

export function wordPiece(vocab: Record<string, number>): WordPiece {
  const v = new Map(Object.entries(vocab));
  const id = (t: string): number => {
    const n = v.get(t);
    if (n === undefined) throw new Error(`the vocabulary has no ${t} token`);
    return n;
  };
  const unk = id("[UNK]");
  const cache = new Map<string, number[]>();
  const word = (w: string): number[] => {
    const hit = cache.get(w);
    if (hit) return hit;
    const chars = [...w];
    let ids: number[] = [];
    if (chars.length > 100) ids = [unk];
    else {
      let start = 0;
      while (start < chars.length) {
        let end = chars.length;
        let found: number | undefined;
        while (start < end) {
          const piece = (start > 0 ? "##" : "") + chars.slice(start, end).join("");
          found = v.get(piece);
          if (found !== undefined) break;
          end--;
        }
        if (found === undefined) {
          ids = [unk];
          break;
        }
        ids.push(found);
        start = end;
      }
    }
    if (cache.size < 50_000) cache.set(w, ids);
    return ids;
  };
  return {
    cls: id("[CLS]"),
    sep: id("[SEP]"),
    encode: (text) => basicTokens(text).flatMap(word),
  };
}

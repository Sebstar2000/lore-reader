// SPDX-License-Identifier: AGPL-3.0-only
// Per-language reference lists of ordinary words, for the term index's rare terms (ING-35). Release 1
// has English only (D07): `reference/en-common.bin`, built by tools/terms/build.ts from public-domain
// books. The file holds 4-byte SHA-256 prefixes of normalised words, sorted, never the words.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export interface WordReference {
  /** Whether a normalised word is ordinary in the language. */
  common(normalised: string): boolean;
}

const cache = new Map<string, WordReference | null>();

/** Must match tools/terms/build.ts. */
export function referencePrefix(normalised: string): number {
  return createHash("sha256").update(normalised, "utf8").digest().readUInt32BE(0);
}

/** The reference list for a book language (`en`, `en-GB`...), or null when there is none. */
export function wordReference(lang: string | null | undefined): WordReference | null {
  const base = (lang ?? "").toLowerCase().split("-")[0]!;
  if (cache.has(base)) return cache.get(base)!;
  let ref: WordReference | null = null;
  if (base === "en") {
    const buf = readFileSync(path.join(import.meta.dirname, "reference", "en-common.bin"));
    const list = new Uint32Array(buf.length / 4);
    for (let i = 0; i < list.length; i++) list[i] = buf.readUInt32BE(i * 4);
    ref = {
      common: (w) => {
        const x = referencePrefix(w);
        let lo = 0;
        let hi = list.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (list[mid]! === x) return true;
          if (list[mid]! < x) lo = mid + 1;
          else hi = mid - 1;
        }
        return false;
      },
    };
  }
  cache.set(base, ref);
  return ref;
}

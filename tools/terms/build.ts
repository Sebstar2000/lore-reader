// SPDX-License-Identifier: AGPL-3.0-only
// Builds server/src/boundary/reference/en-common.bin, the English reference list the term index uses to
// tell rare words from ordinary ones (ING-35).
//
// Source: 200 public-domain English books from Project Gutenberg (120 fiction, 80 non-fiction: history,
// essays, philosophy, science, biography and travel), chosen once from the catalogue by an even spread
// over book numbers, with dictionaries, indexes, grammars, verse and drama left out. Only the numbers are
// kept here. A word is common when it appears in lower case in at least `minBooks` of them. The file holds
// no words (C5): each is normalised as the term index does and stored as the first 4 bytes of its
// SHA-256 (big-endian), sorted. A false match (about 1 in 100,000) only ever makes a rare word count as
// ordinary, which serves less screening, never more.
//
//   node tools/terms/build.ts            download (politely, one book at a time), build and write
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { normaliseTerm } from "../../server/src/boundary/terms.ts";

// prettier-ignore
const books = [
  1, 15, 299, 580, 857, 1026, 1392, 1700, 1740, 2034, 2426, 2579, 2772, 3108, 3263, 3684, 3741, 3972, 4147, 4426,
  4721, 4732, 5234, 5409, 5484, 5735, 5973, 6267, 6399, 6900, 7150, 7359, 7724, 8170, 8425, 8924, 9458, 9592,
  10149, 10675, 10876, 11520, 11676, 12259, 12644, 13019, 13579, 13933, 14524, 14697, 15580, 15693, 16215, 16496,
  17129, 17138, 18091,
  18284, 18957, 19136, 19818, 20091, 20678, 21225, 21575, 22272, 22288, 23005, 23293, 23511, 24085,
  24423, 24758, 25232, 25595, 26140, 26514, 27250, 27511, 28118, 28444, 29143, 29468, 29660, 30255,
  30284, 30884, 31034, 31601, 31888, 32132, 32474, 32651, 33048, 33211, 33664, 34256, 34384, 34882,
  35437, 35596, 36027, 36626, 36740, 37296, 37793, 38069, 38855, 38895, 39772, 39926, 40483, 40918,
  41020, 41590, 41770, 42459, 42887, 43154, 43806, 44196, 44860, 45351, 45771, 46586, 46750, 47695,
  47794, 48821, 48838, 49742, 50002, 50753, 50909, 51380, 51702, 51922, 52713, 52729, 53648, 54030,
  54581, 54919, 55721, 55727, 56748, 56795, 57851, 57904, 58834, 58899, 59515, 60133, 60309, 60946,
  61365, 61481, 62181, 62684, 63073, 63721, 64082, 64135, 64640, 65142, 65208, 65782, 66215, 66250,
  66631, 67280, 67504, 67798, 68482, 68741, 68966, 69584, 70165, 70391, 71037, 71202, 71869, 72283,
  72410, 73091, 73503, 73579, 74205, 74664, 75096, 75840, 76265, 76722, 77471, 77596, 78217, 78618,
  78723, 79178, 79598,
];
const minBooks = 3;
const out = path.resolve(import.meta.dirname, "../../server/src/boundary/reference/en-common.bin");

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const df = new Map<string, number>();
let used = 0;
for (const id of books) {
  const res = await fetch(`https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`, {
    headers: { "user-agent": "lore-reader-build (term reference list)" },
  });
  if (!res.ok) {
    console.warn(`skipped ${id}: ${res.status}`);
    await delay(1000);
    continue;
  }
  let text = await res.text();
  // Only the book: Project Gutenberg's header and licence are the same in every file.
  const start = text.search(/\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i);
  const end = text.search(/\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG/i);
  if (start >= 0) text = text.slice(text.indexOf("\n", start) + 1, end > start ? end : undefined);
  const seen = new Set<string>();
  for (const m of text.matchAll(/\p{Ll}[\p{L}'’]*/gu)) {
    const w = normaliseTerm(m[0]);
    if (w.length >= 3 && !w.includes(" ")) seen.add(w);
  }
  for (const w of seen) df.set(w, (df.get(w) ?? 0) + 1);
  used++;
  await delay(1000);
}
if (used < books.length * 0.9) throw new Error(`only ${used} of ${books.length} books could be read`);

const prefixes = new Set<number>();
for (const [w, n] of df) if (n >= minBooks) prefixes.add(referencePrefix(w));
const sorted = [...prefixes].sort((a, b) => a - b);
const buf = Buffer.alloc(sorted.length * 4);
sorted.forEach((p, i) => buf.writeUInt32BE(p, i * 4));
writeFileSync(out, buf);
console.log(`read ${used} books; wrote ${sorted.length} common words to ${path.relative(process.cwd(), out)}`);

/** Must match server/src/boundary/reference.ts. */
function referencePrefix(normalised: string): number {
  return createHash("sha256").update(normalised, "utf8").digest().readUInt32BE(0);
}

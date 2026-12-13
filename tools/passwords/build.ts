// SPDX-License-Identifier: AGPL-3.0-only
// Builds server/src/auth/common-passwords.bin, the bundled list of common passwords (SRV-20).
//
// Source: SecLists (MIT licence, copyright Daniel Miessler), Passwords/Common-Credentials/Pwdb_top-1000000.txt
// at a pinned commit, checked by SHA-256. Only entries of at least 12 characters are kept, since shorter
// passwords are refused by length anyway. The plaintext is never committed: each entry is lower-cased and
// stored as the first 4 bytes of its SHA-256 (big-endian), sorted, so the file holds no words (C5) and stays small.
// A 4-byte prefix gives a false-positive rate around 1 in 100,000, which only ever refuses a password.
//
//   node tools/passwords/build.ts            fetch, verify and write the file
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

const commit = "9cfd326edb28835f4f3413dfc3532063b483be10";
const file = "Passwords/Common-Credentials/Pwdb_top-1000000.txt";
const sha256 = "e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8";
const minLength = 12;
const out = path.resolve(import.meta.dirname, "../../server/src/auth/common-passwords.bin");

const res = await fetch(`https://raw.githubusercontent.com/danielmiessler/SecLists/${commit}/${file}`);
if (!res.ok) throw new Error(`download failed: ${res.status}`);
const bytes = Buffer.from(await res.arrayBuffer());
const actual = createHash("sha256").update(bytes).digest("hex");
if (actual !== sha256) throw new Error(`checksum mismatch: ${actual}`);

const prefixes = new Set<number>();
for (const line of bytes.toString("utf8").split(/\r?\n/)) {
  if ([...line].length < minLength) continue;
  prefixes.add(commonPasswordPrefix(line));
}
const sorted = [...prefixes].sort((a, b) => a - b);
const buf = Buffer.alloc(sorted.length * 4);
sorted.forEach((p, i) => buf.writeUInt32BE(p, i * 4));
writeFileSync(out, buf);
console.log(`wrote ${sorted.length} entries to ${path.relative(process.cwd(), out)}`);

/** Must match server/src/auth/passwords.ts. */
function commonPasswordPrefix(password: string): number {
  return createHash("sha256").update(password.toLowerCase(), "utf8").digest().readUInt32BE(0);
}

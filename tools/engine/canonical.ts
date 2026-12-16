// SPDX-License-Identifier: AGPL-3.0-only
// Converts fixture books to canonical text for the engine's browser tests and the D13 spike, using the
// server's own import pipeline (M04), so the engine is tested on exactly what the server would serve.
// Output is generated, never committed: engine/e2e/.generated/<id>.json, one file per book, shaped like
// the Canonical Text API's manifest plus every section's blocks. The engine (MPL-2.0) reads this as data;
// it never imports server code.
//
//   node tools/engine/canonical.ts [id ...]     (default: the books the engine tests and the spike use)
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildCanonical } from "../../server/src/library/build.ts";
import { convertEpub } from "../../server/src/library/epub.ts";
import { emptyChoices } from "../../server/src/library/types.ts";
import { zipEpubDirectory } from "../../server/src/testing/zip.ts";

const root = path.resolve(import.meta.dirname, "../..");
const out = path.join(root, "engine/e2e/.generated");
const limits = { maxEntries: 10_000, maxTotalBytes: 1 << 30, maxRatio: 200, maxPixels: 40_000_000 };
const defaults = ["stevenson-jekyll-hyde", "rossetti-goblin-market", "wilde-earnest", "meditations-long"];

mkdirSync(out, { recursive: true });
for (const id of process.argv.length > 2 ? process.argv.slice(2) : defaults) {
  const bytes = zipEpubDirectory(path.join(root, "fixtures/books", id, "epub"));
  const { book } = convertEpub(bytes, limits);
  const built = buildCanonical({ raw: book, choices: emptyChoices(), sourceIdentity: `fixture:${id}` });
  const sections = built.sections.map((s) => ({
    id: s.id,
    ordinal: s.ordinal,
    role: s.role,
    counts: s.counts,
    title: s.title ?? null,
    level: s.level ?? null,
  }));
  const file = path.join(out, `${id}.json`);
  writeFileSync(
    file,
    JSON.stringify({ id, contentVersion: built.contentVersion, sections, blocks: built.blocks, units: built.units }),
  );
  const types = new Set(built.blocks.map((b) => b.type));
  const marks = new Set(built.blocks.flatMap((b) => b.marks.map((m) => m.kind)));
  console.log(`${id}: ${built.blocks.length} blocks, ${sections.length} sections; ${[...types]}; marks ${[...marks]}`);
}

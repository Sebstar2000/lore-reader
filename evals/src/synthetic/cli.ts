// SPDX-License-Identifier: AGPL-3.0-only
// generate-synthetic: write a synthetic book and its truth manifest.
//   node evals/src/synthetic/cli.ts --seed 1 --shape basic --out fixtures/synthetic/synthetic-basic
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { generateSyntheticBook, SHAPES, type ShapeName } from "./generate.ts";

const { values } = parseArgs({
  options: { seed: { type: "string" }, shape: { type: "string" }, out: { type: "string" } },
});
const shape = values.shape as ShapeName | undefined;
if (!values.seed || !shape || !(shape in SHAPES) || !values.out) {
  console.error(`usage: --seed <int> --shape <${Object.keys(SHAPES).join("|")}> --out <dir>`);
  process.exit(2);
}
const book = generateSyntheticBook(Number(values.seed), SHAPES[shape]);
mkdirSync(values.out, { recursive: true });
writeFileSync(path.join(values.out, "canonical.json"), `${JSON.stringify(book.canonical, null, 2)}\n`);
writeFileSync(path.join(values.out, "truth.json"), `${JSON.stringify(book.truth, null, 2)}\n`);
console.log(
  `wrote ${book.canonical.blocks.length} blocks and ${book.truth.sentinels.length} sentinels to ${values.out}`,
);

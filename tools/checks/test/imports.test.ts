// SPDX-License-Identifier: AGPL-3.0-only
// The import rule for the context and conversation modules (B3, D26) must fail on each forbidden import:
// the database, canonical text, the search index, ingestion and the unbounded boundary helpers.
import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..", "..", "..");
const eslint = new ESLint({ cwd: root });

async function errors(file: string, source: string): Promise<string[]> {
  const [r] = await eslint.lintText(source, { filePath: path.join(root, file) });
  return r!.messages.filter((m) => m.ruleId === "no-restricted-imports").map((m) => m.message);
}

const forbidden = [
  'import { DatabaseSync } from "node:sqlite";',
  'import { transaction } from "../db/sqlite.ts";',
  'import { CanonicalText } from "../library/text.ts";',
  'import { SearchIndex } from "../search/indexer.ts";',
  'import { runJob } from "../ingestion/runner.ts";',
  'import { searchUnbounded } from "../boundary/unbounded.ts";',
  'import type { Boundary } from "../boundary/core.ts";',
];

describe("context and conversation import rule (B3)", { tags: ["repo"] }, () => {
  for (const dir of ["context", "conversation"])
    it(`refuses every forbidden import in ${dir}/`, async () => {
      for (const line of forbidden) {
        const found = await errors(`server/src/${dir}/planted.ts`, `${line}\nexport const x = 1;\n`);
        expect(found, line).toHaveLength(1);
      }
    });

  it("allows the bounded layer and lets only the stores open the database", async () => {
    const ok = 'import type { BoundedData } from "../boundary/layer.ts";\nexport const x = 1;\n';
    expect(await errors("server/src/conversation/planted.ts", ok)).toEqual([]);
    const db = 'import { DatabaseSync } from "node:sqlite";\nexport const x = 1;\n';
    expect(await errors("server/src/conversation/store.ts", db)).toEqual([]);
    expect(await errors("server/src/context/traces.ts", db)).toEqual([]);
    const text = 'import { CanonicalText } from "../library/text.ts";\nexport const x = 1;\n';
    expect(await errors("server/src/conversation/store.ts", text)).toHaveLength(1);
  });
});

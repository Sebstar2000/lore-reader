// SPDX-License-Identifier: AGPL-3.0-only
// One read path (B3, BND-20, acceptance criterion 5): no reader-facing module reads book knowledge
// around the bounded data layer, and a deliberately unbounded read is caught.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { check, checkTree } from "./static-check.ts";

const src = path.resolve(import.meta.dirname, "..");

describe("one read path (BND-20)", { tags: ["repo"] }, () => {
  it("finds no unbounded read in any reader-facing module", () => {
    expect(checkTree(src)).toEqual([]);
  });

  it("fails a deliberately unbounded read", () => {
    const planted = [
      `import { TermStore } from "../boundary/unbounded.ts";`,
      `import type { Boundary } from "../boundary/core.ts";`,
      `const r = await passages.searchUnbounded(bookId, q);`,
      `const hits = text.findQuote(bookId, { exact });`,
      `db.prepare("SELECT * FROM passages WHERE book_id = ?")`,
      `db.prepare(\`SELECT p.id FROM books b JOIN facts f ON f.book_id = b.id\`)`,
    ];
    const found = check("routes/planted.ts", planted.join("\n"));
    expect(found.map((f) => f.line)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("allows the bounded layer and the Boundary service", () => {
    const ok = [
      `import type { BoundaryService } from "../boundary/service.ts";`,
      `import type { BoundedData } from "../boundary/layer.ts";`,
      `const b = boundary.resolve(userId, { bookIds: [id] }, "follow");`,
      `const t = await bounded.searchPassages(b, q);`,
    ];
    expect(check("routes/ok.ts", ok.join("\n"))).toEqual([]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Kept context traces (BND-44): who sees what, full text only when tracing is on, expiry, deletion.
import { afterEach, describe, expect, it } from "vitest";
import type { Instance } from "../instance.ts";
import { openTestInstance, seedUser, testEnv, type TestEnv } from "../testing/harness.ts";
import type { Assembly } from "./assemble.ts";
import { TraceStore } from "./traces.ts";

let t: TestEnv;
let inst: Instance;
afterEach(() => {
  inst?.close();
  t?.cleanup();
});

const assembly = (bookId: string): Assembly =>
  ({
    parts: [{ kind: "user", text: "the reader's own words" }],
    citationMap: [],
    excerpts: [],
    trace: {
      recipe: "chat",
      inputHash: "h",
      boundary: { key: "k", mode: "follow", books: [{ bookId }] },
    },
  }) as unknown as Assembly;

describe("context traces (BND-44)", { tags: ["integration"] }, () => {
  it("keeps metadata for its retention, full text only when tracing is on, and drops a deleted book's", async () => {
    t = testEnv();
    inst = await openTestInstance(t);
    const owner = await seedUser(inst.db, t, "owner");
    const other = await seedUser(inst.db, t, "other");
    const tracing = new Set<string>();
    const store = new TraceStore({
      db: inst.db,
      clock: t.clock,
      ids: t.ids,
      retentionDays: () => 2,
      devFullText: () => false,
      userTracing: (u) => tracing.has(u),
    });
    const quiet = store.save(owner, assembly("b1"));
    tracing.add(owner);
    const kept = store.save(owner, assembly("b2"), { turnId: "turn-1" });
    expect(store.get(quiet, { userId: owner, admin: false })).toMatchObject({ input: null, fullTextKept: false });
    expect(store.get(kept, { userId: owner, admin: false })?.input).toEqual([
      { kind: "user", text: "the reader's own words" },
    ]);
    // An admin sees another user's trace as metadata only; another member sees nothing (P2).
    expect(store.get(kept, { userId: other, admin: true })).toMatchObject({ input: null, fullTextKept: true });
    expect(store.get(kept, { userId: other, admin: false })).toBeNull();
    store.finish(kept, { screening: [{ kind: "future-term-withheld", termId: "t1" }] });
    expect(store.get(kept, { userId: owner, admin: false })?.trace.screening).toHaveLength(1);
    store.bookDeleted("b1");
    expect(store.get(quiet, { userId: owner, admin: false })).toBeNull();
    t.clock.advance(3 * 86_400_000);
    expect(store.get(kept, { userId: owner, admin: false })).toBeNull();
    expect(store.purge()).toBe(1);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Units through the import flow (LIB-23, LIB-41, §4.1): detected at preflight, listed in the report,
// rejected or re-started by the reader, stored with the text, served in the manifest with labels and
// titles, and required by the per-unit policy.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, fixtureEpub, type Json, readingBasis, upload } from "../testing/library.ts";

const unlimited = { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" };

let t: TestEnv;
let app: App;
let alice: Client;
let aliceId: string;

beforeAll(async () => {
  t = testEnv(unlimited);
  app = await startTestApp(t);
  aliceId = await seedUser(app.instance.db, t, "alice");
  alice = { app, headers: cookieFor(app, aliceId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const preflight = (id: string, revision: number, edits: Json): Promise<{ status: number; json: Json }> =>
  api(alice, "POST", `/api/v1/imports/${id}/preflight`, { revision, edits });

describe("units in the import flow", { tags: ["integration"], timeout: 60_000 }, () => {
  it("lists detected units, lets the reader reject them or move their starts, and stores them", async () => {
    const up = await upload(alice, fixtureEpub("epictetus-long-short-works"), "short-works.epub");
    expect(up.json.status).toBe("awaiting-confirmation");
    const r = up.json.report;
    expect(r.structure.units).toBe(234);
    expect(r.structure.accepted).toBe(true);
    expect(r.structure.list[0]).toMatchObject({ kind: "entry", label: "1" });
    expect(r.structure.facets.find((f: Json) => f.facet === "units")).toMatchObject({ applied: true });

    // Rejecting units leaves plain prose, a different content version, and refuses per-unit.
    const rejected = await preflight(up.json.id, r.revision, { units: { accept: false } });
    expect(rejected.status).toBe(200);
    expect(rejected.json.report.structure).toMatchObject({ units: 0, accepted: false, list: [] });
    expect(rejected.json.report.contentVersion).not.toBe(r.contentVersion);
    const perUnit = await preflight(up.json.id, rejected.json.report.revision, {
      profile: { profileId: "philosophy-essays", policy: "per-unit" },
    });
    expect(perUnit.status).toBe(400);

    // Editing starts: keep only the first two, so the second runs to its section's end.
    const starts = r.structure.list.slice(0, 2).map((u: Json) => u.startKey);
    const moved = await preflight(up.json.id, rejected.json.report.revision, { units: { accept: true, starts } });
    expect(moved.status).toBe(200);
    expect(moved.json.report.structure.list.map((u: Json) => u.startKey)).toEqual(starts);
    const bad = await preflight(up.json.id, moved.json.report.revision, { units: { starts: ["no-such-block"] } });
    expect(bad.status).toBe(400);

    // Back to detection, choose per-unit, confirm.
    const reset = await preflight(up.json.id, moved.json.report.revision, {
      units: null,
      profile: { profileId: "philosophy-essays", policy: "per-unit" },
    });
    expect(reset.json.report.structure.units).toBe(234);
    const done = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, {
      revision: reset.json.report.revision,
    });
    expect(done.status).toBe(200);
    const bookId = done.json.result.bookId;
    const m = (await api(alice, "GET", `/api/v1/books/${bookId}/text`)).json;
    expect(m.units).toHaveLength(234);
    expect(m.units[0]).toMatchObject({ kind: "entry", label: "1", title: "I" });
    expect(m.sections.find((s: Json) => s.unitIds.length)).toBeTruthy();
  });

  it("labels discourses with their book and number, and titles them", async () => {
    const up = await upload(alice, fixtureEpub("epictetus-long-discourses"), "discourses.epub");
    const done = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, {
      revision: up.json.report.revision,
    });
    const m = (await api(alice, "GET", `/api/v1/books/${done.json.result.bookId}/text`)).json;
    expect(m.units).toHaveLength(95);
    expect(m.units[0]).toMatchObject({ kind: "discourse", label: "I.1" });
    expect(m.units[0].title).toMatch(/^I: Of the Things/);
  });

  it("moves reach across a revision only from evidence: a merge with an unread entry is not reached, a split of a read one is", async () => {
    const reached = async (bookId: string): Promise<string[]> =>
      (await api(alice, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${aliceId}`)).json.body.reachedUnits;
    let n = 0;
    /** Reports reading from the book's first block to the end of block `seq`. */
    const readTo = async (bookId: string, version: string, seq: number): Promise<void> => {
      const v = app.text.view(bookId, version);
      const from = { blockId: v.blocks[0]!.id, offset: 0 };
      const to = { blockId: v.blocks[seq]!.id, offset: v.blocks[seq]!.text.length };
      const s = (await api(alice, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${aliceId}`)).json;
      const r = await api(alice, "POST", `/api/v1/books/${bookId}/reading/reports`, {
        expectedOwner: aliceId,
        basis: await readingBasis(alice, aliceId, bookId),
        contentVersion: version,
        reports: [{ reportId: `rep-units-${n++}`, kind: "span", from, to, via: "reading" }],
        position: { baseRevision: s.revision, locator: to },
      });
      expect(r.json.results[0].status, JSON.stringify(r.json)).toBe("applied");
    };
    const confirm = async (up: { json: Json }, edits?: Json): Promise<string> => {
      let rev = up.json.report.revision;
      if (edits) {
        const pre = await preflight(up.json.id, rev, edits);
        expect(pre.status, JSON.stringify(pre.json)).toBe(200);
        rev = pre.json.report.revision;
      }
      const done = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: rev });
      expect(done.status, JSON.stringify(done.json)).toBe(200);
      return done.json.result.contentVersion as string;
    };
    // Meditations: numbered entries share a section (one per book of the work).
    const bytes = fixtureEpub("meditations-long");
    const first = await upload(alice, bytes, "meditations.epub");
    expect(first.json.status, JSON.stringify(first.json).slice(0, 300)).toBe("awaiting-confirmation");
    const starts: string[] = first.json.report.structure.list.map((u: Json) => u.startKey);
    const v1 = await confirm(first);
    const bookId = (await api(alice, "GET", `/api/v1/imports/${first.json.id}`)).json.result.bookId as string;
    const view1 = app.text.view(bookId, v1);
    const u1 = view1.units;
    // The first two entries that share a section: dropping the second's start merges them.
    const k = u1.findIndex(
      (u, i) =>
        i + 1 < u1.length && view1.blocks[u.startSeq]!.sectionId === view1.blocks[u1[i + 1]!.startSeq]!.sectionId,
    );
    expect(k).toBeGreaterThanOrEqual(0);
    const [a1, b1] = [u1[k]!, u1[k + 1]!];
    await readTo(bookId, v1, a1.endSeq);
    expect(await reached(bookId)).toContain(a1.id);
    expect(await reached(bookId)).not.toContain(b1.id);

    // Merge: the merged entry holds text never reached, so it is not reached; its id is new though it
    // starts where the first did, so nothing keyed by that entry (a unit summary) applies to it.
    const v2 = await confirm(await upload(alice, bytes, "meditations.epub", { targetBookId: bookId }), {
      units: { accept: true, starts: starts.filter((_, i) => i !== k + 1) },
    });
    const merged = app.text.view(bookId, v2).units.find((u) => u.startSeq === a1.startSeq)!;
    expect(merged.endSeq).toBe(b1.endSeq);
    expect(merged.id).not.toBe(a1.id);
    expect(await reached(bookId)).not.toContain(merged.id);

    // Read the merged entry, then split it again with detection: both halves were reached.
    await readTo(bookId, v2, merged.endSeq);
    expect(await reached(bookId)).toContain(merged.id);
    const v3 = await confirm(await upload(alice, bytes, "meditations.epub", { targetBookId: bookId }), { units: null });
    const u3 = app.text.view(bookId, v3).units;
    expect(u3[k]!.id).toBe(a1.id);
    expect(await reached(bookId)).toEqual(expect.arrayContaining([u3[k]!.id, u3[k + 1]!.id]));
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Units through the import flow (LIB-23, LIB-41, §4.1): detected at preflight, listed in the report,
// rejected or re-started by the reader, stored with the text, served in the manifest with labels and
// titles, and required by the per-unit policy.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, fixtureEpub, type Json, upload } from "../testing/library.ts";

const unlimited = { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" };

let t: TestEnv;
let app: App;
let alice: Client;

beforeAll(async () => {
  t = testEnv(unlimited);
  app = await startTestApp(t);
  alice = { app, headers: cookieFor(app, await seedUser(app.instance.db, t, "alice")) };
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
});

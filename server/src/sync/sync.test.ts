// SPDX-License-Identifier: AGPL-3.0-only
// M08 sync protocol checks (sync-and-offline §10): the shared conformance scenarios in api/sync/, the
// keep-both history rule, preferences scopes, change hints, and a multi-device race simulation in which
// three to five simulated clients edit, partition and reconnect, then must converge without losing text.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyPatch, type Body, type Envelope, type MutationResult, rebase } from "@lore/api";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, testSeed, type TestEnv } from "../testing/harness.ts";
import { api, type Client, type Json } from "../testing/library.ts";
import type { FieldSpec, RecordType } from "./registry.ts";

const unlimited = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
};

interface Conformance {
  types: Record<string, Omit<RecordType, "name"> & { fields: Record<string, FieldSpec> }>;
  scenarios: { name: string; steps: Json[] }[];
}

const conformance = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../../api/sync/conformance.json"), "utf8"),
) as Conformance;
const testTypes: RecordType[] = Object.entries(conformance.types).map(([name, t]) => ({ ...t, name }));
testTypes.push({
  ...testTypes[0]!,
  name: "longNote",
  maxBodyBytes: 100_000,
  fields: { text: { kind: "string", merge: "keep-both", clearable: true, max: 80_000 } },
});

let t: TestEnv;
let app: App;
let n = 0;

beforeAll(async () => {
  t = testEnv(unlimited);
  app = await startTestApp(t, { syncTypes: testTypes });
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

async function newUser(): Promise<string> {
  return seedUser(app.instance.db, t, `user${++n}`);
}

const as = (userId: string): Client => ({ app, headers: cookieFor(app, userId) });

async function push(
  userId: string,
  mutations: Json[],
  expectedOwner = userId,
): Promise<{ status: number; json: Json }> {
  return api(as(userId), "POST", "/api/v1/sync/push", { expectedOwner, mutations });
}

async function pull(
  userId: string,
  q: { cursor?: string; limit?: number; types?: string; bookId?: string } = {},
): Promise<{ status: number; json: Json }> {
  const qs = new URLSearchParams({ expectedOwner: userId });
  for (const [k, v] of Object.entries(q)) if (v !== undefined) qs.set(k, String(v));
  return api(as(userId), "GET", `/api/v1/sync/changes?${qs}`);
}

/** Pull every page after a cursor. */
async function pullAll(userId: string, cursor?: string): Promise<{ changes: Envelope[]; cursor: string }> {
  const changes: Envelope[] = [];
  let c = cursor;
  for (;;) {
    const r = await pull(userId, { ...(c ? { cursor: c } : {}), limit: 50 });
    expect(r.status).toBe(200);
    changes.push(...(r.json.changes as Envelope[]));
    c = r.json.nextCursor;
    if (!r.json.hasMore) return { changes, cursor: c! };
  }
}

describe("sync conformance (sync-and-offline §10.1)", { tags: ["integration", "deterministic"] }, () => {
  conformance.scenarios.forEach((sc, i) => {
    it(sc.name, async () => {
      const users: Record<string, string> = { a: await newUser(), b: await newUser() };
      const prefix = `s${i}x`;
      const subst = (v: Json): Json => {
        if (typeof v === "string") {
          const m = /^@@(\d+)$/.exec(v);
          if (m) return "x".repeat(Number(m[1]));
          if (v === "$a") return users["a"];
          if (v === "$b") return users["b"];
          return v;
        }
        if (Array.isArray(v)) return v.map(subst);
        if (v && typeof v === "object")
          return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "id" ? `${prefix}${x}` : subst(x)]));
        return v;
      };
      const cursors: Record<string, string | undefined> = { start: undefined };
      for (const step of sc.steps) {
        if (step.advanceDays) t.clock.advance(step.advanceDays * 86_400_000);
        if (step.purge) app.sync.purgeTombstones(t.config.sync.tombstoneRetentionDays);
        if (step.push) {
          const user = users[step.as]!;
          const expectedOwner = step.expectedOwner ? (subst(step.expectedOwner) as string) : user;
          const r = await push(user, subst(step.push), expectedOwner);
          if (step.expectError) {
            expect(r.json.code).toBe(step.expectError);
            continue;
          }
          expect(r.status, JSON.stringify(r.json)).toBe(200);
          const results = r.json.results as MutationResult[];
          expect(results.length).toBe(step.expect.length);
          step.expect.forEach((e: Json, k: number) => {
            const got = results[k]!;
            const where = `${sc.name} step result ${k}: ${JSON.stringify(got)}`;
            expect(got.status, where).toBe(e.status);
            if (e.reason) expect(got.reason, where).toBe(e.reason);
            if (e.permanent !== undefined) expect(got.permanent, where).toBe(e.permanent);
            if (e.noRecord) expect(got.record, where).toBeUndefined();
            if (e.revision !== undefined) expect(got.record?.revision, where).toBe(e.revision);
            if (e.deleted !== undefined) expect(got.record?.deleted, where).toBe(e.deleted);
            if (e.ownerId !== undefined) expect(got.record?.ownerId, where).toBe(subst(e.ownerId));
            if (e.body !== undefined) expect(got.record?.body, where).toEqual(e.body);
          });
        }
        if (step.pull) {
          const user = users[step.as]!;
          const from = cursors[step.pull.from];
          const r = await pull(user, {
            ...(from ? { cursor: from } : {}),
            ...(step.pull.limit ? { limit: step.pull.limit } : {}),
          });
          if (step.expectError) {
            expect(r.json.code).toBe(step.expectError);
            continue;
          }
          expect(r.status).toBe(200);
          if (step.pull.save) cursors[step.pull.save] = r.json.nextCursor;
          const got = r.json.changes as Envelope[];
          expect(got.map((c) => c.id)).toEqual((step.expectChanges as Json[]).map((c) => `${prefix}${c.id}`));
          (step.expectChanges as Json[]).forEach((c, k) => {
            if (c.deleted !== undefined) expect(got[k]!.deleted).toBe(c.deleted);
            if (c.revision !== undefined) expect(got[k]!.revision).toBe(c.revision);
          });
        }
      }
    });
  });
});

describe("sync protocol (SYNC-1 to SYNC-12)", { tags: ["integration"] }, () => {
  it("keeps the losing text of a conflict in history (Release 1 keep-both, NOTE-I6)", async () => {
    const u = await newUser();
    const id = "hist-note-0001";
    await push(u, [{ mutationId: "c-1-000001", type: "conformanceNote", id, op: "create", set: { text: "base" } }]);
    // Device one edits and wins; device two edited the same base and rebases.
    const one = await push(u, [
      { mutationId: "d1-0000001", type: "conformanceNote", id, op: "update", baseRevision: 1, set: { text: "phone" } },
    ]);
    expect(one.json.results[0].status).toBe("applied");
    const two = await push(u, [
      { mutationId: "d2-0000001", type: "conformanceNote", id, op: "update", baseRevision: 1, set: { text: "tablet" } },
    ]);
    expect(two.json.results[0].status).toBe("conflict");
    const patch = rebase(
      { base: { text: "base" }, working: { text: "tablet" } },
      two.json.results[0].record.body as Body,
      { text: "keep-both" },
    );
    const three = await push(u, [
      {
        mutationId: "d2-0000002",
        type: "conformanceNote",
        id,
        op: "update",
        baseRevision: 2,
        rebasedFrom: 1,
        ...patch,
      },
    ]);
    const rec = three.json.results[0].record as Envelope;
    expect(rec.body).toEqual({ text: "tablet" });
    expect(rec.history?.map((h) => h.text)).toEqual(["phone"]);
    // A plain later edit on the same device is not a conflict and adds no history.
    const four = await push(u, [
      { mutationId: "d2-0000003", type: "conformanceNote", id, op: "update", baseRevision: 3, set: { text: "later" } },
    ]);
    expect(four.json.results[0].record.history.length).toBe(1);
  });

  it("keeps one preferences document per scope and refuses books the user cannot see", async () => {
    const u = await newUser();
    const first = await push(u, [
      {
        mutationId: "p-00000001",
        type: "preferences",
        id: "prefs-device-a1",
        op: "create",
        set: { scope: "user", fontSize: 5 },
      },
    ]);
    expect(first.json.results[0].status).toBe("applied");
    const second = await push(u, [
      {
        mutationId: "p-00000002",
        type: "preferences",
        id: "prefs-device-b1",
        op: "create",
        set: { scope: "user", fontSize: 7 },
      },
    ]);
    expect(second.json.results[0]).toMatchObject({ status: "conflict", reason: "scope-exists" });
    expect(second.json.results[0].record.id).toBe("prefs-device-a1");
    const book = await push(u, [
      {
        mutationId: "p-00000003",
        type: "preferences",
        id: "prefs-book-0001",
        op: "create",
        set: { scope: "book", bookId: "no-such-book", fontSize: 7 },
      },
    ]);
    expect(book.json.results[0]).toMatchObject({ status: "rejected", reason: "no-access" });
    const bad = await push(u, [
      {
        mutationId: "p-00000004",
        type: "preferences",
        id: "prefs-device-a1",
        op: "update",
        baseRevision: 1,
        set: { scope: "book" },
      },
    ]);
    expect(bad.json.results[0]).toMatchObject({ status: "rejected", reason: "immutable-field" });
  });

  it("filters pulls by type and book without moving anything else (SYNC-11)", async () => {
    const u = await newUser();
    await push(u, [
      { mutationId: "f-00000001", type: "conformanceNote", id: "filter-note-01", op: "create", set: { text: "x" } },
      { mutationId: "f-00000002", type: "preferences", id: "filter-prefs-01", op: "create", set: { scope: "user" } },
    ]);
    const r = await pull(u, { types: "preferences" });
    expect((r.json.changes as Envelope[]).map((c) => c.id)).toEqual(["filter-prefs-01"]);
  });

  it("refuses an expected owner that is not the session's user, and requires one (SYNC-9)", async () => {
    const u = await newUser();
    const other = await newUser();
    expect((await pull(u)).status).toBe(200);
    const r = await api(as(u), "GET", `/api/v1/sync/changes?expectedOwner=${other}`);
    expect(r).toMatchObject({ status: 409, json: { code: "sync.owner-mismatch" } });
    expect((await api(as(u), "GET", `/api/v1/sync/changes`)).status).toBe(400);
  });

  it("limits batch sizes (SYNC-12)", async () => {
    const u = await newUser();
    const many = Array.from({ length: 201 }, (_, i) => ({
      mutationId: `big-${String(i).padStart(6, "0")}`,
      type: "conformanceNote",
      id: `big-note-${String(i).padStart(6, "0")}`,
      op: "create",
      set: {},
    }));
    expect((await push(u, many)).status).toBe(400);
  });

  it("streams change numbers as hints (SYNC-42)", async () => {
    const u = await newUser();
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/sync/hints?expectedOwner=${u}`, {
      headers: cookieFor(app, u),
      signal: ctrl.signal,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) throw new Error("stream ended");
        text += dec.decode(value);
      }
    };
    await until('"changeNumber":0');
    await push(u, [{ mutationId: "h-00000001", type: "conformanceNote", id: "hint-note-001", op: "create", set: {} }]);
    await until('"changeNumber":1');
    ctrl.abort();
  });

  it("ends the streams of an account that is signed out or turned off, at once (SRV-24)", async () => {
    const open = async (u: string): Promise<{ ended: () => Promise<string> }> => {
      const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/sync/hints?expectedOwner=${u}`, {
        headers: cookieFor(app, u),
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(200);
      return { ended: () => res.text() };
    };
    const u = await newUser();
    const a = await open(u);
    app.accounts.sessions.revokeAll(u);
    expect(await a.ended()).toContain("signed-out");
    const b = await open(u);
    app.accounts.setStatus(u, "disabled");
    expect(await b.ended()).toContain("signed-out");
    const v = await newUser();
    const c = await open(v);
    app.instance.db.prepare(`UPDATE sessions SET idle_expires_at = '2000-01-01' WHERE user_id = ?`).run(v);
    app.accounts.sessions.purge();
    expect(await c.ended()).toContain("signed-out");
  });

  it("cuts a page by size and goes on from its cursor without losing a record", async () => {
    const u = await newUser();
    const ids = Array.from({ length: 60 }, (_, i) => `page-note-${String(i).padStart(4, "0")}`);
    for (let i = 0; i < ids.length; i += 10) {
      const batch = ids.slice(i, i + 10).map((id) => ({
        mutationId: `m-${id}`,
        type: "longNote",
        id,
        op: "create",
        set: { text: "x".repeat(79_000) },
      }));
      expect((await push(u, batch)).status).toBe(200);
    }
    const first = (await pull(u)).json;
    expect(first.hasMore).toBe(true);
    expect(first.changes.length).toBeLessThan(ids.length);
    const second = (await pull(u, { cursor: first.nextCursor })).json;
    expect(second.hasMore).toBe(false);
    expect([...first.changes, ...second.changes].map((c: { id: string }) => c.id)).toEqual(ids);
  });

  it("bounds a record's history by size, not only by count", async () => {
    const u = await newUser();
    const text = (c: string): string => c.repeat(60_000);
    const id = "size-note-0001";
    await push(u, [{ mutationId: "s-00000001", type: "longNote", id, op: "create", set: { text: text("a") } }]);
    for (let rev = 1; rev <= 4; rev++) {
      const r = await push(u, [
        {
          mutationId: `s-0000001${rev}`,
          type: "longNote",
          id,
          op: "update",
          baseRevision: rev,
          rebasedFrom: Math.max(1, rev - 1),
          set: { text: text(String(rev)) },
        },
      ]);
      expect(r.json.results[0].status).toBe("applied");
      const kept = (r.json.results[0].record?.history ?? []) as { text: string }[];
      if (rev > 1) expect(kept.length).toBe(1); // A second entry of 60,000 characters would pass the limit.
    }
  });

  it("refuses names every object has, as the unknown fields they are", async () => {
    const u = await newUser();
    for (const field of ["constructor", "toString", "hasOwnProperty"]) {
      const r = await push(u, [
        {
          mutationId: `p-${field}-00001`,
          type: "conformanceNote",
          id: `proto-${field}`,
          op: "create",
          set: { [field]: "x" },
        },
      ]);
      expect([r.status, r.json.results[0].status]).toEqual([200, "rejected"]);
    }
  });
});

// ---- Multi-device simulation (§10.3) ----

interface Local {
  base: Body | null;
  working: Body | null;
  revision: number;
  /** The revision first edited, kept across rebases. */
  editedFrom: number | null;
  dirty: boolean;
  deleted: boolean;
  isNew: boolean;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const strategies = { text: "keep-both", colour: "rebase", tags: "set-merge" } as const;

describe("multi-device convergence (§10.3)", { tags: ["integration", "deterministic"] }, () => {
  it("three to five devices with partitions converge and lose no text", async () => {
    const seed = testSeed();
    const rand = rng(seed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const u = await newUser();
    const devices = Array.from({ length: 3 + Math.floor(rand() * 3) }, (_, d) => ({
      name: `dev${d}`,
      online: true,
      store: new Map<string, Local>(),
      cursor: undefined as string | undefined,
      mut: 0,
    }));
    let created = 0;
    let texts = 0;
    /** Text a conflict replaced on the server, per record: it must survive in history. */
    const losing = new Map<string, Set<string>>();
    const maxAttempts = 3;
    let conflicts = 0;

    type Device = (typeof devices)[number];
    const mid = (d: Device): string => `${d.name}-m${String(++d.mut).padStart(6, "0")}`;

    async function sync(d: Device): Promise<void> {
      for (const [id, l] of d.store) {
        if (!l.dirty) continue;
        for (let attempt = 0; attempt < maxAttempts && l.dirty; attempt++) {
          let m: Json;
          if (l.isNew) {
            m = { mutationId: mid(d), type: "conformanceNote", id, op: "create", set: l.working };
          } else if (l.deleted) {
            m = { mutationId: mid(d), type: "conformanceNote", id, op: "delete", baseRevision: l.revision };
          } else {
            const p = rebase({ base: l.base!, working: l.working! }, l.base!, strategies);
            m = {
              mutationId: mid(d),
              type: "conformanceNote",
              id,
              op: "update",
              baseRevision: l.revision,
              set: p.set,
              clear: p.clear,
              ...(l.editedFrom !== null && l.editedFrom !== l.revision ? { rebasedFrom: l.editedFrom } : {}),
            };
          }
          const r = await push(u, [m]);
          expect(r.status).toBe(200);
          const res = r.json.results[0] as MutationResult;
          if (res.status === "applied") {
            const rec = res.record!;
            d.store.set(id, {
              base: rec.body ?? null,
              working: rec.body ?? null,
              revision: rec.revision,
              editedFrom: null,
              dirty: false,
              deleted: rec.deleted,
              isNew: false,
            });
            break;
          }
          expect(res.status, JSON.stringify(res)).toBe("conflict");
          conflicts++;
          const srv = res.record!;
          if (srv.deleted) {
            // Delete versus edit: an edit with text comes back as a new record; otherwise the delete wins.
            const editedText =
              !l.deleted && l.working && l.base && JSON.stringify(l.working["text"]) !== JSON.stringify(l.base["text"]);
            d.store.set(id, {
              base: null,
              working: null,
              revision: srv.revision,
              editedFrom: null,
              dirty: false,
              deleted: true,
              isNew: false,
            });
            if (editedText) {
              const nid = `restored-${String(++created).padStart(6, "0")}`;
              d.store.set(nid, {
                base: null,
                working: { ...l.working! },
                revision: 0,
                editedFrom: null,
                dirty: true,
                deleted: false,
                isNew: true,
              });
            }
            break;
          }
          if (l.deleted) {
            // Local delete versus a server edit: the delete wins, on the new revision.
            d.store.set(id, { ...l, revision: srv.revision, base: srv.body ?? null });
            continue;
          }
          const server = srv.body!;
          if (
            l.working!["text"] !== undefined &&
            JSON.stringify(l.working!["text"]) !== JSON.stringify(l.base!["text"]) &&
            server["text"] !== undefined &&
            JSON.stringify(server["text"]) !== JSON.stringify(l.base!["text"]) &&
            JSON.stringify(server["text"]) !== JSON.stringify(l.working!["text"])
          ) {
            const set = losing.get(id) ?? new Set<string>();
            set.add(server["text"] as string);
            losing.set(id, set);
          }
          const p = rebase({ base: l.base!, working: l.working! }, server, strategies);
          const working = JSON.parse(JSON.stringify(applyPatch(server, p))) as Body;
          d.store.set(id, {
            base: server,
            working,
            revision: srv.revision,
            editedFrom: l.editedFrom ?? l.revision,
            dirty: true,
            deleted: false,
            isNew: false,
          });
          // Next attempt pushes the rebased patch on the server's revision.
          Object.assign(l, d.store.get(id)!);
        }
      }
      const { changes, cursor } = await pullAll(u, d.cursor);
      d.cursor = cursor;
      for (const c of changes) {
        if (c.type !== "conformanceNote") continue;
        const l = d.store.get(c.id);
        // A pull never overwrites a dirty record; it refreshes the base (SYNC-14).
        if (l?.dirty && !l.isNew) {
          l.base = c.body ?? null;
          continue;
        }
        if (l?.dirty) continue;
        d.store.set(c.id, {
          base: c.body ?? null,
          working: c.body ?? null,
          revision: c.revision,
          editedFrom: null,
          dirty: false,
          deleted: c.deleted,
          isNew: false,
        });
      }
    }

    function edit(d: Device): void {
      const live = [...d.store.entries()].filter(([, l]) => !l.deleted && l.working);
      const roll = rand();
      if (roll < 0.25 || live.length === 0) {
        const id = `sim-${String(++created).padStart(6, "0")}`;
        d.store.set(id, {
          base: null,
          working: { text: `t${++texts}`, tags: [] },
          revision: 0,
          editedFrom: null,
          dirty: true,
          deleted: false,
          isNew: true,
        });
        return;
      }
      const [, l] = pick(live);
      const kind = rand();
      if (kind < 0.08 && !l.isNew) {
        l.deleted = true;
      } else if (kind < 0.55) {
        l.working = { ...l.working!, text: `t${++texts}` };
      } else if (kind < 0.75) {
        l.working = { ...l.working!, colour: pick(["red", "blue", "green"]) };
      } else if (kind < 0.85) {
        const w = { ...l.working! };
        delete w["colour"];
        l.working = w;
      } else {
        const tags = new Set((l.working!["tags"] as string[] | undefined) ?? []);
        const tag = pick(["a", "b", "c", "d"]);
        if (tags.has(tag)) tags.delete(tag);
        else tags.add(tag);
        l.working = { ...l.working!, tags: [...tags] };
      }
      l.dirty = true;
    }

    for (let round = 0; round < 40; round++) {
      for (const d of devices) {
        if (rand() < 0.15) d.online = !d.online;
        const edits = Math.floor(rand() * 3);
        for (let e = 0; e < edits; e++) edit(d);
        if (d.online && rand() < 0.6) await sync(d);
      }
    }
    // Reconnect everyone and sync until quiet.
    for (let pass = 0; pass < 4; pass++) for (const d of devices) await sync(d);

    const { changes } = await pullAll(u);
    const server = new Map(changes.filter((c) => c.type === "conformanceNote").map((c) => [c.id, c]));
    for (const d of devices) {
      for (const [id, l] of d.store) {
        expect(l.dirty, `${d.name} ${id} still dirty`).toBe(false);
        const s = server.get(id)!;
        expect(l.deleted, `${d.name} ${id}`).toBe(s.deleted);
        if (!s.deleted) expect(l.working, `${d.name} ${id}`).toEqual(s.body);
      }
      expect([...d.store.keys()].sort()).toEqual([...server.keys()].sort());
    }
    // The run must actually have raced.
    expect(conflicts, `seed ${seed}`).toBeGreaterThan(0);
    // No text that lost a conflict is gone: it is in the record's history.
    for (const [id, lost] of losing) {
      const s = server.get(id)!;
      if (s.deleted) continue;
      const kept = new Set([...(s.history ?? []).map((h) => h.text as string), s.body!["text"] as string]);
      for (const x of lost) expect(kept.has(x), `${id} lost "${x}" (seed ${seed})`).toBe(true);
    }
  }, 60_000);
});

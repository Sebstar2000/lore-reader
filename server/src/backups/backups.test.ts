// SPDX-License-Identifier: AGPL-3.0-only
// SRV-48 to SRV-51; acceptance 10. The M01 done-when check "restore of a test instance is exact" is the
// "restores exactly" test below.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseLockedError } from "../db/database.ts";
import { migrations } from "../db/migrations/index.ts";
import type { Migration } from "../db/migrations.ts";
import {
  dump,
  dumpDatabase,
  openTestInstance,
  seedUser,
  startTestApp,
  testEnv,
  testOrigin,
  testPassword,
  type TestEnv,
} from "../testing/harness.ts";
import { restore, RestoreError, verifyBackup } from "./restore.ts";
import { pageOf } from "../http/pagination.ts";
import {
  type BackupManifest,
  backupSortKey,
  databaseFileName,
  isoWeek,
  listBackupDir,
  manifestFileName,
  nextSlot,
  retainedIds,
} from "./service.ts";

const envs: TestEnv[] = [];
const env = (): TestEnv => {
  const t = testEnv();
  envs.push(t);
  return t;
};
afterEach(() => {
  for (const t of envs.splice(0)) t.cleanup();
});

function writeSome(db: import("node:sqlite").DatabaseSync, n: number, prefix: string): void {
  const stmt = db.prepare(
    `INSERT INTO instance_settings (key, value, updated_at) VALUES (?, ?, '2026-01-01T00:00:00Z')`,
  );
  // One transaction per group: the backup runs off the main thread and can land between statements.
  db.exec("BEGIN");
  for (let i = 0; i < n; i++) stmt.run(`${prefix}.${i}`, JSON.stringify(i));
  db.exec("COMMIT");
}

describe("backups", { tags: ["integration"] }, () => {
  it("writes a snapshot, the config file and a manifest with hashes (SRV-49)", async () => {
    const t = env();
    mkdirSync(path.dirname(t.config.paths.configFile), { recursive: true });
    writeFileSync(t.config.paths.configFile, `# test\n`);
    const inst = await openTestInstance(t);
    const id = await inst.backups.backupNow("manual", "test");
    const dir = path.join(t.config.paths.backups, id);
    const m = JSON.parse(readFileSync(path.join(dir, manifestFileName), "utf8")) as BackupManifest;
    expect(m).toMatchObject({
      format: "lore-backup",
      formatVersion: "1.0.0",
      kind: "manual",
      reason: "test",
      schemaVersion: migrations.length,
      instanceId: inst.instanceId,
      pinned: false,
      dataFiles: [],
    });
    expect(m.files.map((f) => f.path)).toEqual([databaseFileName, "config/lore.toml"]);
    expect(m.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true);
    // The instance key is never in a backup (SRV-O2).
    expect(existsSync(path.join(dir, "config", "instance.key"))).toBe(false);
    inst.close();
  });

  it("takes a consistent snapshot while writes continue (acceptance 10)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    writeSome(inst.db, 2000, "before");
    const pending = inst.backups.backupNow("manual", "concurrent");
    // Writes queued while the backup runs land after the snapshot point or in it, never half.
    const writer = (async () => {
      for (let i = 0; i < 20; i++) {
        writeSome(inst.db, 10, `during${i}`);
        await new Promise((r) => setImmediate(r));
      }
    })();
    const [id] = await Promise.all([pending, writer]);
    const snap = dumpDatabase(path.join(t.config.paths.backups, id, databaseFileName));
    expect(snap.split("\n").filter((l) => l.includes('"before.'))).toHaveLength(2000);
    // Every write group is either wholly in the snapshot or wholly absent.
    for (let i = 0; i < 20; i++) {
      const n = snap.split("\n").filter((l) => l.includes(`"during${i}.`)).length;
      expect([0, 10]).toContain(n);
    }
    await expect(verifyBackup(path.join(t.config.paths.backups, id), migrations.length)).resolves.toBeDefined();
    inst.close();
  });

  it("restores exactly, after backing up the state it replaces (SRV-51)", async () => {
    const t = env();
    mkdirSync(path.dirname(t.config.paths.configFile), { recursive: true });
    writeFileSync(t.config.paths.configFile, `# version one\n`);
    const inst = await openTestInstance(t);
    writeSome(inst.db, 50, "kept");
    const id = await inst.backups.backupNow("manual", "golden");
    const golden = dump(inst.db);
    writeSome(inst.db, 10, "later");
    inst.db.prepare(`DELETE FROM instance_settings WHERE key = 'kept.3'`).run();
    inst.close();
    writeFileSync(t.config.paths.configFile, `# version two\n`);

    const result = await restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id });
    expect(result.restored.id).toBe(id);
    expect(result.secretsNeedReentry).toBe(false);
    expect(dumpDatabase(t.config.paths.database)).toBe(golden);
    expect(readFileSync(t.config.paths.configFile, "utf8")).toBe(`# version one\n`);

    // The replaced state is itself a backup, and restoring it brings the later writes back.
    const safety = result.safetyBackupId!;
    const back = await restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: safety });
    const after = dumpDatabase(t.config.paths.database);
    expect(after).toContain('"later.9"');
    expect(after).not.toContain('"kept.3"');
    expect(back.restored.kind).toBe("pre-destructive");
  });

  it("signs everyone out and cancels open links after a restore, and refuses a backup that does not hash its database", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const userId = await seedUser(inst.db, t, "old-device");
    const later = "2999-01-01T00:00:00.000Z";
    inst.db
      .prepare(
        `INSERT INTO sessions (id, user_id, kind, token_hash, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
         VALUES ('s', ?, 'cookie', 'h', '', '', ?, ?)`,
      )
      .run(userId, later, later);
    inst.db
      .prepare(
        `INSERT INTO invites (id, kind, token_hash, target_user_id, created_at, expires_at) VALUES ('i', 'reset', 'h', ?, '', ?)`,
      )
      .run(userId, later);
    const id = await inst.backups.backupNow("manual", "sessions");
    inst.close();
    const common = { config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log };
    await restore({ ...common, backup: id });
    const after = await openTestInstance(t);
    expect(after.db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get()).toEqual({ n: 0 });
    expect(after.db.prepare(`SELECT COUNT(*) AS n FROM invites WHERE revoked_at IS NULL`).get()).toEqual({ n: 0 });
    after.close();

    const file = path.join(t.config.paths.backups, id, "manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { files: { path: string }[] };
    manifest.files = manifest.files.filter((f) => f.path !== databaseFileName);
    writeFileSync(file, JSON.stringify(manifest));
    await expect(restore({ ...common, backup: id })).rejects.toThrow(/does not list its database/);
  });

  it("leaves no old sign-in usable when a restore is cut short after the swap (SRV-51)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const userId = await seedUser(inst.db, t, "old-device");
    const later = "2999-01-01T00:00:00.000Z";
    inst.db
      .prepare(
        `INSERT INTO sessions (id, user_id, kind, token_hash, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
         VALUES ('s', ?, 'cookie', 'h', '', '', ?, ?)`,
      )
      .run(userId, later, later);
    inst.db
      .prepare(
        `INSERT INTO invites (id, kind, token_hash, target_user_id, created_at, expires_at) VALUES ('i', 'reset', 'h', ?, '', ?)`,
      )
      .run(userId, later);
    const id = await inst.backups.backupNow("manual", "sessions");
    inst.db.exec(`UPDATE users SET username = 'renamed since'`);
    inst.close();
    // The first thing to happen after the swap fails: opening the restored database, which migrates it.
    const broken: Migration = {
      version: migrations.length + 1,
      name: "test-broken",
      up: () => {
        throw new Error("cut short");
      },
    };
    await expect(
      restore({
        config: t.config,
        clock: t.clock,
        ids: t.ids,
        log: t.logs.log,
        backup: id,
        migrations: [...migrations, broken],
      }),
    ).rejects.toThrow();
    const db = new DatabaseSync(t.config.paths.database, { readOnly: true });
    expect(db.prepare(`SELECT username FROM users WHERE id = ?`).get(userId)).toEqual({ username: "old-device" });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get()).toEqual({ n: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM invites WHERE revoked_at IS NULL`).get()).toEqual({ n: 0 });
    db.close();
  });

  it("lets nothing from the backup back in: every sign-in, invite and reset link is refused (SRV-51)", async () => {
    const t = env();
    let app = await startTestApp(t);
    const call = async (method: string, at: string, headers: Record<string, string>, body?: unknown) =>
      (
        await fetch(`http://127.0.0.1:${app.port()}${at}`, {
          method,
          headers: { origin: testOrigin, "content-type": "application/json", ...headers },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      ).status;
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE role = 'admin'`).get() as { id: string }).id;
    const readerId = await seedUser(app.instance.db, t, "reader");
    const { accounts } = app;
    const browser = { cookie: `${accounts.sessions.cookieName}=${accounts.sessions.create(readerId, "cookie").token}` };
    const device = { authorization: `Bearer ${accounts.sessions.create(readerId, "device", "Phone").token}` };
    const invite = accounts.createInvite(adminId, "member", undefined).token;
    const reset = accounts.issueResetLink(adminId, readerId).token;
    for (const who of [browser, device]) expect(await call("GET", "/api/v1/me", who)).toBe(200);
    const id = await app.instance.backups.backupNow("manual", "in use");
    await app.stop("test");
    await restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id });
    app = await startTestApp(t);
    try {
      for (const who of [browser, device]) expect(await call("GET", "/api/v1/me", who)).toBe(401);
      const password = "a brand new passphrase";
      const accept = { token: invite, username: "guest", password };
      expect(await call("POST", "/api/v1/auth/invites/accept", {}, accept)).toBe(404);
      expect(await call("POST", "/api/v1/auth/reset", {}, { token: reset, password })).toBe(404);
      const signIn = { identifier: "reader", password: testPassword };
      expect(await call("POST", "/api/v1/auth/sign-in", {}, signIn)).toBe(200);
    } finally {
      await app.stop("test");
    }
  });

  it("restores onto a fresh volume from a backup directory path", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    writeSome(inst.db, 5, "x");
    const id = await inst.backups.backupNow("manual", "move");
    const golden = dump(inst.db);
    inst.close();

    const fresh = env();
    const r = await restore({
      config: fresh.config,
      clock: fresh.clock,
      ids: fresh.ids,
      log: fresh.logs.log,
      backup: path.join(t.config.paths.backups, id),
    });
    expect(r.safetyBackupId).toBeUndefined();
    expect(dumpDatabase(fresh.config.paths.database)).toBe(golden);
  });

  it("restores over a current database that will not open, keeping it aside (review must-fix 1)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    writeSome(inst.db, 5, "good");
    const id = await inst.backups.backupNow("manual", "good");
    const golden = dump(inst.db);
    inst.close();
    writeFileSync(t.config.paths.database, "this is not a database, it is a broken disk");
    writeFileSync(t.config.paths.database + "-wal", "junk");

    const r = await restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id });
    expect(r.safetyBackupId).toBeUndefined();
    expect(r.movedAside).toMatch(/lore\.db\.corrupt-\d{8}T\d{6}Z$/);
    expect(readFileSync(r.movedAside!, "utf8")).toContain("broken disk");
    expect(dumpDatabase(t.config.paths.database)).toBe(golden);
  });

  it("refuses a backup that fails its hash check", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const id = await inst.backups.backupNow("manual", "x");
    inst.close();
    appendFileSync(path.join(t.config.paths.backups, id, databaseFileName), "tampered");
    await expect(
      restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id }),
    ).rejects.toThrow(/fails its hash check/);
  });

  it("refuses while the server holds the database", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const id = await inst.backups.backupNow("manual", "x");
    await expect(
      restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id }),
    ).rejects.toBeInstanceOf(DatabaseLockedError);
    inst.close();
  });

  it("refuses a backup from a newer schema, and migrates an older one", async () => {
    const extra: Migration = {
      version: migrations.length + 1,
      name: "test-extra",
      up: (db) => db.exec(`CREATE TABLE test_extra (id INTEGER PRIMARY KEY) STRICT`),
    };
    const t = env();
    const inst = await openTestInstance(t);
    const oldId = await inst.backups.backupNow("manual", "old schema");
    inst.close();
    const upgraded = await openTestInstance(t, { migrations: [...migrations, extra] });
    const newId = await upgraded.backups.backupNow("manual", "new schema");
    upgraded.close();

    await expect(
      restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: newId }),
    ).rejects.toBeInstanceOf(RestoreError);

    const r = await restore({
      config: t.config,
      clock: t.clock,
      ids: t.ids,
      log: t.logs.log,
      backup: oldId,
      migrations: [...migrations, extra],
    });
    expect(r.schemaVersion).toBe(migrations.length + 1);
  });

  it("lists from the directory alone, skipping anything that is not a backup", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const id = await inst.backups.backupNow("manual", "x");
    inst.close();
    // A manifest that claims another id, and a directory with a hostile name, are both ignored.
    const fake = path.join(t.config.paths.backups, "20260101T000000Z-manual-abcdef");
    mkdirSync(fake);
    writeFileSync(
      path.join(fake, manifestFileName),
      readFileSync(path.join(t.config.paths.backups, id, manifestFileName), "utf8").replace(id, "../../escape"),
    );
    mkdirSync(path.join(t.config.paths.backups, "not-a-backup"));
    expect((await listBackupDir(t.config.paths.backups)).map((m) => m.id)).toEqual([id]);
  });

  it("orders backups taken in the same second consistently for paging", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await inst.backups.backupNow("manual", `same second ${i}`));
      t.clock.advance(100);
    }
    const all = await inst.backups.list();
    const keys = all.map(backupSortKey);
    expect([...keys].sort().reverse()).toEqual(keys);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = pageOf(all, { limit: 2, cursor }, backupSortKey);
      seen.push(...page.items.map((m) => m.id));
      cursor = page.items.length ? backupSortKey(page.items[page.items.length - 1]!) : undefined;
      if (!page.nextCursor) break;
    } while (cursor);
    expect(seen.sort()).toEqual([...ids].sort());
    inst.close();
  });

  it("pins, lists newest first, and cleans interrupted backups", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const a = await inst.backups.backupNow("manual", "a");
    t.clock.advance(1000);
    const b = await inst.backups.backupNow("manual", "b");
    expect((await inst.backups.list()).map((m) => m.id)).toEqual([b, a]);
    expect((await inst.backups.pin(a, true))?.pinned).toBe(true);
    expect((await inst.backups.get(a))?.pinned).toBe(true);
    expect(await inst.backups.get("../etc")).toBeUndefined();
    mkdirSync(path.join(t.config.paths.backups, "x.partial"));
    await inst.backups.cleanPartials();
    expect(existsSync(path.join(t.config.paths.backups, "x.partial"))).toBe(false);
    inst.close();
  });

  it("runs the scheduled backup once a day and applies retention", async () => {
    const t = env();
    t.clock.set("2026-03-02T02:59:00Z");
    const inst = await openTestInstance(t);
    expect(await inst.backups.tick()).toBeUndefined();
    t.clock.set("2026-03-02T03:00:30Z");
    const first = await inst.backups.tick();
    expect(first).toBeDefined();
    expect(await inst.backups.tick()).toBeUndefined();
    expect((await inst.backups.nextScheduled()).toISOString()).toBe("2026-03-03T03:00:00.000Z");
    for (let day = 3; day <= 31; day++) {
      t.clock.set(`2026-03-${String(day).padStart(2, "0")}T03:01:00Z`);
      expect(await inst.backups.tick()).toBeDefined();
    }
    const scheduled = (await inst.backups.list()).filter((m) => m.kind === "scheduled");
    // 7 daily (Mar 25-31) plus the newest of 4 ISO weeks; Mar 29 (Sun) and Mar 31 already count.
    expect(scheduled.map((m) => m.startedAt.slice(0, 10))).toEqual([
      "2026-03-31",
      "2026-03-30",
      "2026-03-29",
      "2026-03-28",
      "2026-03-27",
      "2026-03-26",
      "2026-03-25",
      "2026-03-22",
      "2026-03-15",
    ]);
    inst.close();
  });
});

describe("backup schedule and retention rules", { tags: ["unit"] }, () => {
  const m = (id: string, kind: BackupManifest["kind"], startedAt: string, pinned = false): BackupManifest => ({
    format: "lore-backup",
    formatVersion: "1.0.0",
    id,
    kind,
    reason: "",
    startedAt,
    finishedAt: startedAt,
    appVersion: "0",
    schemaVersion: 1,
    instanceId: null,
    pinned,
    files: [],
    dataFiles: [],
  });
  const policy = { keepDaily: 2, keepWeekly: 2, keepOtherDays: 30, keepOtherNewest: 1 };

  it("keeps pinned backups, recent dailies, weekly representatives and recent others", () => {
    const all = [
      m("d1", "scheduled", "2026-03-10T03:00:00Z"),
      m("d2", "scheduled", "2026-03-09T03:00:00Z"),
      m("d3", "scheduled", "2026-03-08T03:00:00Z"),
      m("d4", "scheduled", "2026-03-01T03:00:00Z"),
      m("d5", "scheduled", "2026-02-20T03:00:00Z", true),
      m("o1", "manual", "2026-01-01T00:00:00Z"),
      m("o2", "manual", "2025-12-01T00:00:00Z"),
      m("o3", "pre-migration", "2026-03-05T00:00:00Z"),
    ];
    const keep = retainedIds(all, policy, new Date("2026-03-10T12:00:00Z"));
    expect([...keep].sort()).toEqual(["d1", "d2", "d3", "d5", "o1", "o3"]);
  });

  it("computes ISO weeks and the next slot", () => {
    expect(isoWeek(new Date("2026-01-01T00:00:00Z"))).toBe("2026-W01");
    expect(isoWeek(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
    expect(nextSlot("03:00", new Date("2026-03-02T01:00:00Z"), undefined).toISOString()).toBe(
      "2026-03-02T03:00:00.000Z",
    );
    expect(nextSlot("03:00", new Date("2026-03-02T05:00:00Z"), new Date("2026-03-02T03:00:10Z")).toISOString()).toBe(
      "2026-03-03T03:00:00.000Z",
    );
    expect(nextSlot("03:00", new Date("2026-03-02T05:00:00Z"), new Date("2026-03-01T03:00:10Z")).toISOString()).toBe(
      "2026-03-02T03:00:00.000Z",
    );
  });
});

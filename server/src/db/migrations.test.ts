// SPDX-License-Identifier: AGPL-3.0-only
// SRV-29, SRV-30, SRV-I4, SRV-I5; acceptance 9 and 16.
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { databaseFileName } from "../backups/service.ts";
import { dumpDatabase, openTestInstance, testEnv, type TestEnv } from "../testing/harness.ts";
import { serverVersion } from "../version.ts";
import { DatabaseLockedError } from "./database.ts";
import {
  checkMigrationList,
  migrate,
  MigrationFailedError,
  SchemaTooNewError,
  schemaVersion,
  type Migration,
} from "./migrations.ts";
import { migrations } from "./migrations/index.ts";

const envs: TestEnv[] = [];
const env = (): TestEnv => {
  const t = testEnv();
  envs.push(t);
  return t;
};
afterEach(() => {
  for (const t of envs.splice(0)) t.cleanup();
});

const addNotes: Migration = {
  version: migrations.length + 1,
  name: "test-notes",
  up: (db) => db.exec(`CREATE TABLE test_notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`),
};
const broken: Migration = {
  version: migrations.length + 2,
  name: "test-broken",
  up: (db) => {
    db.exec(`CREATE TABLE test_half (id INTEGER PRIMARY KEY)`);
    throw new Error("forced failure");
  },
};

describe("migrations", { tags: ["integration"] }, () => {
  it("the real migration list is numbered 1..n with kebab-case names", () => {
    expect(() => checkMigrationList(migrations)).not.toThrow();
  });

  it("a fresh instance migrates without a backup (there is nothing to protect)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    expect(inst.migration).toMatchObject({ from: 0, to: migrations.length, backupId: undefined });
    expect(await inst.backups.list()).toEqual([]);
    const rows = inst.db.prepare(`SELECT version, name, applied_at, app_version FROM schema_migrations`).all();
    expect(rows).toEqual(
      migrations.map((m) => ({
        version: m.version,
        name: m.name,
        applied_at: "2026-03-02T10:00:00.000Z",
        app_version: serverVersion,
      })),
    );
    inst.close();
  });

  it("takes a pre-migration backup of the old schema before migrating (the M01 done-when check)", async () => {
    const t = env();
    const first = await openTestInstance(t);
    first.db
      .prepare(`INSERT INTO instance_settings (key, value, updated_at) VALUES ('instance.displayName', '"Home"', 'x')`)
      .run();
    first.close();
    const before = dumpDatabase(t.config.paths.database);

    const second = await openTestInstance(t, { migrations: [...migrations, addNotes] });
    expect(second.migration.from).toBe(migrations.length);
    expect(second.migration.to).toBe(migrations.length + 1);
    const backups = await second.backups.list();
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({
      kind: "pre-migration",
      schemaVersion: migrations.length,
      id: second.migration.backupId,
    });
    // The backup holds the state before the migration, exactly.
    expect(dumpDatabase(path.join(t.config.paths.backups, backups[0]!.id, databaseFileName))).toBe(before);
    expect(second.schemaVersion).toBe(migrations.length + 1);
    second.close();
  });

  it("a failed migration leaves the database equal to the backup", async () => {
    const t = env();
    (await openTestInstance(t)).close();
    await expect(openTestInstance(t, { migrations: [...migrations, addNotes, broken] })).rejects.toBeInstanceOf(
      MigrationFailedError,
    );
    const inst = await openTestInstance(t); // the original list: still at the real schema version
    const [backup] = await inst.backups.list();
    expect(backup?.kind).toBe("pre-migration");
    inst.close();
    expect(dumpDatabase(t.config.paths.database)).toBe(
      dumpDatabase(path.join(t.config.paths.backups, backup!.id, databaseFileName)),
    );
  });

  it("refuses to start against a newer schema", async () => {
    const t = env();
    (await openTestInstance(t, { migrations: [...migrations, addNotes] })).close();
    const err = await openTestInstance(t).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SchemaTooNewError);
    expect((err as Error).message).toMatch(/newer than this server supports.*restore/);
  });

  it("does not migrate when the backup fails (SRV-50)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    await expect(
      migrate(inst.db, {
        migrations: [...migrations, addNotes],
        ctx: { clock: t.clock, ids: t.ids },
        appVersion: "test",
        fresh: false,
        backup: () => Promise.reject(new Error("disk full")),
      }),
    ).rejects.toThrow("disk full");
    expect(schemaVersion(inst.db)).toBe(migrations.length);
    inst.close();
  });

  it("a second process on the same database refuses to start (SRV-6)", async () => {
    const t = env();
    const first = await openTestInstance(t);
    await expect(openTestInstance(t)).rejects.toBeInstanceOf(DatabaseLockedError);
    first.close();
    (await openTestInstance(t)).close();
  });
});

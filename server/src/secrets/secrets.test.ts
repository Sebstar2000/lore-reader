// SPDX-License-Identifier: AGPL-3.0-only
// The secret store and the instance key (SRV-71, SRV-51, SRV-13, P5; acceptance 8 and 10).
import { cpSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { restore } from "../backups/restore.ts";
import { BootError } from "../instance.ts";
import { openTestInstance, testEnv, type TestEnv } from "../testing/harness.ts";
import { readInstanceKey, rotateInstanceKey, SecretNeedsReentryError } from "./store.ts";

const envs: TestEnv[] = [];
const env = (): TestEnv => {
  const t = testEnv();
  envs.push(t);
  return t;
};
afterEach(() => {
  for (const t of envs.splice(0)) t.cleanup();
});

const canary = "sk-canary-0123456789abcdef";

describe("secret store", { tags: ["integration"] }, () => {
  it("generates an owner-only instance key at first run and encrypts secrets under it", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    const file = t.config.paths.instanceKeyFile;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readInstanceKey(file)).toBeDefined();
    inst.secrets.putSecret("provider.test", canary);
    expect(inst.secrets.useSecret("provider.test", (v) => v)).toBe(canary);
    expect(inst.secrets.useSecret("missing", (v) => v)).toBeUndefined();
    // Ciphertext only: the value is not in the database file, and listing shows no value.
    inst.close();
    expect(readFileSync(t.config.paths.database).includes(canary)).toBe(false);
    const again = await openTestInstance(t);
    expect(JSON.stringify(again.secrets.list())).not.toContain(canary);
    expect(again.secrets.list()).toMatchObject([{ purpose: "provider.test", needsReentry: false }]);
    again.close();
  });

  it("refuses to start when secrets exist and the key file is missing (SRV-13)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    inst.secrets.putSecret("provider.test", canary);
    inst.close();
    rmSync(t.config.paths.instanceKeyFile);
    const err = await openTestInstance(t).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BootError);
    expect((err as BootError).problems.map((p) => p.env)).toEqual(["LORE_PATHS__INSTANCE_KEY_FILE"]);
  });

  it("restore without the instance key marks secrets for re-entry and everything else works (SRV-51, acceptance 10)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    inst.secrets.putSecret("provider.test", canary);
    const id = await inst.backups.backupNow("manual", "with a secret");
    inst.close();
    // The backup never holds the key.
    expect(existsSync(path.join(t.config.paths.backups, id, "config", "instance.key"))).toBe(false);

    // A new machine: same backup directory, a fresh data directory with no key.
    const fresh = env();
    cpSync(t.config.paths.backups, fresh.config.paths.backups, { recursive: true });
    const result = await restore({
      config: fresh.config,
      clock: fresh.clock,
      ids: fresh.ids,
      log: fresh.logs.log,
      backup: id,
    });
    expect(result.secretsNeedReentry).toBe(true);
    expect(result.instanceKeyCreated).toBe(true);
    const restored = await openTestInstance(fresh);
    expect(restored.secrets.list()).toMatchObject([{ purpose: "provider.test", needsReentry: true }]);
    expect(() => restored.secrets.useSecret("provider.test", (v) => v)).toThrow(SecretNeedsReentryError);
    // Entering it again under the new key clears the mark.
    restored.secrets.putSecret("provider.test", "sk-new");
    expect(restored.secrets.useSecret("provider.test", (v) => v)).toBe("sk-new");
    restored.close();

    // With the same key, a restore keeps secrets usable.
    const same = await restore({ config: t.config, clock: t.clock, ids: t.ids, log: t.logs.log, backup: id });
    expect(same.secretsNeedReentry).toBe(false);
    expect(same.instanceKeyCreated).toBe(false);
  });

  it("reports a secret under another key as needing re-entry, even when a key file was swapped by hand", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    inst.secrets.putSecret("a", "one");
    inst.close();
    writeFileSync(t.config.paths.instanceKeyFile, Buffer.alloc(32, 9).toString("base64") + "\n");
    const swapped = await openTestInstance(t);
    expect(swapped.secrets.list()).toMatchObject([{ purpose: "a", needsReentry: true }]);
    expect(() => swapped.secrets.useSecret("a", (v) => v)).toThrow(SecretNeedsReentryError);
    swapped.close();
  });

  it("rotates the instance key, re-encrypting every secret (SRV-71)", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    inst.secrets.putSecret("a", "one");
    inst.secrets.putSecret("b", "two");
    const before = readFileSync(t.config.paths.instanceKeyFile, "utf8");
    const r = rotateInstanceKey(inst.db, t.config.paths.instanceKeyFile, t.clock);
    expect(r.rotated).toBe(2);
    inst.close();
    expect(readFileSync(t.config.paths.instanceKeyFile, "utf8")).not.toBe(before);
    const after = await openTestInstance(t);
    expect(after.secrets.useSecret("a", (v) => v)).toBe("one");
    expect(after.secrets.useSecret("b", (v) => v)).toBe("two");
    after.close();
  });

  it("completes a rotation interrupted after the re-encryption, at the next boot", async () => {
    const t = env();
    const inst = await openTestInstance(t);
    inst.secrets.putSecret("a", "one");
    const file = t.config.paths.instanceKeyFile;
    const old = readFileSync(file, "utf8");
    rotateInstanceKey(inst.db, file, t.clock);
    inst.close();
    // Simulate a crash before the rename: the new key is still pending and the old file is back.
    writeFileSync(file + ".new", readFileSync(file));
    writeFileSync(file, old);
    const after = await openTestInstance(t);
    expect(existsSync(file + ".new")).toBe(false);
    expect(after.secrets.useSecret("a", (v) => v)).toBe("one");
    after.close();
  });
});

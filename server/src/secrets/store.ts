// SPDX-License-Identifier: AGPL-3.0-only
// The secret store (SRV-71, P5, SRV-I6). Secrets (provider keys, later OIDC client secrets) are encrypted
// with AES-256-GCM under the instance key, bound to their purpose as associated data. The instance key is a
// file under /data/config (or LORE_PATHS__INSTANCE_KEY_FILE) with owner-only permissions, generated at
// first run, never in the config file, never logged and never in a backup (SRV-O2 a).
//
// Each secret records the id of the key that encrypted it. After a restore on a machine without that key,
// the secrets are marked `needs-reentry` and everything else keeps working (SRV-51); the admin enters them
// again. `lore rotate-instance-key` re-encrypts every secret under a new key.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";

export interface InstanceKey {
  key: Buffer;
  /** First 16 hex characters of the key's SHA-256: names the key without revealing it. */
  id: string;
  /** The key file was created by this open. */
  created?: boolean;
}

const keyPattern = /^[A-Za-z0-9+/]{43}=$/;

export function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** The instance key from its file, or undefined when the file is absent or malformed. */
export function readInstanceKey(file: string): InstanceKey | undefined {
  try {
    const text = readFileSync(file, "utf8").trim();
    if (!keyPattern.test(text)) return undefined;
    const key = Buffer.from(text, "base64");
    return { key, id: keyId(key) };
  } catch {
    return undefined;
  }
}

function writeKeyFile(file: string, key: Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
}

/** Secrets that are usable, that is, not waiting for re-entry. */
export function liveSecretCount(db: DatabaseSync): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM secrets WHERE needs_reentry = 0`).get() as { n: number }).n;
}

/**
 * Load the instance key, generating it at first run. Finishes an interrupted rotation: if a rotated key
 * (`<file>.new`) exists and the stored secrets already use it, it replaces the old file; otherwise it is
 * discarded. Returns undefined only when live secrets exist and the key is missing, which boot validation
 * reports (SRV-13).
 */
export function loadOrCreateInstanceKey(db: DatabaseSync, file: string): InstanceKey | undefined {
  const pending = file + ".new";
  if (existsSync(pending)) {
    const next = readInstanceKey(pending);
    const used = next && db.prepare(`SELECT 1 FROM secrets WHERE key_id = ? LIMIT 1`).get(next.id) !== undefined;
    if (used) renameSync(pending, file);
    else rmSync(pending, { force: true });
  }
  const current = readInstanceKey(file);
  if (current) return current;
  if (existsSync(file) || liveSecretCount(db) > 0) return undefined;
  const key = randomBytes(32);
  writeKeyFile(file, key);
  return { key, id: keyId(key), created: true };
}

/** Mark every secret not encrypted under `current` for re-entry (after a restore). Returns how many. */
export function markForReentry(db: DatabaseSync, current: InstanceKey | undefined): number {
  return Number(
    db
      .prepare(`UPDATE secrets SET needs_reentry = 1 WHERE needs_reentry = 0 AND key_id IS NOT ?`)
      .run(current?.id ?? null).changes,
  );
}

function seal(key: InstanceKey, purpose: string, value: string): { ciphertext: Buffer; nonce: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.key, nonce);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce };
}

function open(key: InstanceKey, purpose: string, ciphertext: Uint8Array, nonce: Uint8Array): string {
  const data = Buffer.from(ciphertext);
  const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(nonce));
  decipher.setAAD(Buffer.from(purpose, "utf8"));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString("utf8");
}

export interface SecretInfo {
  purpose: string;
  needsReentry: boolean;
  createdAt: string;
  rotatedAt: string | null;
}

export class SecretNeedsReentryError extends Error {
  constructor(purpose: string) {
    super(`the secret "${purpose}" must be entered again (it was encrypted under another instance key)`);
    this.name = "SecretNeedsReentryError";
  }
}

export class SecretStore {
  private readonly db: DatabaseSync;
  private readonly key: InstanceKey;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(db: DatabaseSync, key: InstanceKey, clock: Clock, ids: Ids) {
    this.db = db;
    this.key = key;
    this.clock = clock;
    this.ids = ids;
  }

  /** Store or replace the secret for `purpose`. Entering it again clears `needs-reentry`. */
  putSecret(purpose: string, value: string): void {
    const now = this.clock.now();
    const { ciphertext, nonce } = seal(this.key, purpose, value);
    this.db
      .prepare(
        `INSERT INTO secrets (id, purpose, ciphertext, nonce, key_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (purpose) DO UPDATE SET ciphertext = excluded.ciphertext, nonce = excluded.nonce,
           key_id = excluded.key_id, rotated_at = excluded.created_at, needs_reentry = 0`,
      )
      .run(uuid7(this.ids, now), purpose, ciphertext, nonce, this.key.id, now.toISOString());
  }

  /**
   * Run `fn` with the secret's value. The value is handed over only for the call, never returned by an
   * API. Undefined when no secret is stored; throws SecretNeedsReentryError when it must be entered again.
   */
  useSecret<T>(purpose: string, fn: (value: string) => T): T | undefined {
    const row = this.db
      .prepare(`SELECT ciphertext, nonce, key_id, needs_reentry FROM secrets WHERE purpose = ?`)
      .get(purpose) as { ciphertext: Uint8Array; nonce: Uint8Array; key_id: string; needs_reentry: number } | undefined;
    if (!row) return undefined;
    if (row.needs_reentry || row.key_id !== this.key.id) throw new SecretNeedsReentryError(purpose);
    return fn(open(this.key, purpose, row.ciphertext, row.nonce));
  }

  deleteSecret(purpose: string): void {
    this.db.prepare(`DELETE FROM secrets WHERE purpose = ?`).run(purpose);
  }

  /** What is stored, without any value (for admin screens and diagnostics). */
  list(): SecretInfo[] {
    return (
      this.db
        .prepare(`SELECT purpose, needs_reentry, key_id, created_at, rotated_at FROM secrets ORDER BY purpose`)
        .all() as {
        purpose: string;
        needs_reentry: number;
        key_id: string;
        created_at: string;
        rotated_at: string | null;
      }[]
    ).map((r) => ({
      purpose: r.purpose,
      // A secret under another key cannot be used, whether or not it was marked (a key file swapped by hand).
      needsReentry: r.needs_reentry === 1 || r.key_id !== this.key.id,
      createdAt: r.created_at,
      rotatedAt: r.rotated_at,
    }));
  }
}

/**
 * Rotate the instance key (CLI, server stopped): write the new key beside the old one, re-encrypt every
 * live secret in one transaction, then move the new key into place. A crash at any point leaves either
 * the old key with the old ciphertexts or the new key pending with the new ones, which the next boot
 * completes (`loadOrCreateInstanceKey`).
 */
export function rotateInstanceKey(db: DatabaseSync, file: string, clock: Clock): { rotated: number; keyId: string } {
  const old = readInstanceKey(file);
  if (!old) throw new Error(`the instance key file ${file} is missing or malformed`);
  const pending = file + ".new";
  rmSync(pending, { force: true });
  const next: InstanceKey = (() => {
    const key = randomBytes(32);
    return { key, id: keyId(key) };
  })();
  writeKeyFile(pending, next.key);
  const at = clock.now().toISOString();
  const rotated = transaction(db, () => {
    const rows = db
      .prepare(`SELECT id, purpose, ciphertext, nonce FROM secrets WHERE needs_reentry = 0 AND key_id = ?`)
      .all(old.id) as { id: string; purpose: string; ciphertext: Uint8Array; nonce: Uint8Array }[];
    const update = db.prepare(`UPDATE secrets SET ciphertext = ?, nonce = ?, key_id = ?, rotated_at = ? WHERE id = ?`);
    for (const r of rows) {
      const sealed = seal(next, r.purpose, open(old, r.purpose, r.ciphertext, r.nonce));
      update.run(sealed.ciphertext, sealed.nonce, next.id, at, r.id);
    }
    return rows.length;
  });
  renameSync(pending, file);
  return { rotated, keyId: next.id };
}

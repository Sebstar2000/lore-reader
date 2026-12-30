// SPDX-License-Identifier: AGPL-3.0-only
// Instance settings (SRV-11): runtime options stored in the database, with typed defaults.
// The admin API to change them, with the audit log, arrives with accounts and admin (M02, M28).
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./determinism.ts";

export const settingDefaults = {
  /** Instance display name (SRV-58). */
  "instance.displayName": "Lore",
  /** Daily scheduled backup time, HH:MM in UTC (SRV-48). */
  "backups.dailyAt": "03:00",
  /** Scheduled backups kept: the newest of each of the last N days, and of each of the last M weeks. */
  "backups.keepDaily": 7,
  "backups.keepWeekly": 4,
  /** Manual, pre-migration and pre-destructive backups are kept this many days... */
  "backups.keepOtherDays": 30,
  /** ...and the newest N of each kind are kept regardless of age. */
  "backups.keepOtherNewest": 3,
  /** Members may add books to the library; when false only admins can, and members' uploads are private (SRV-41, LIB-37). */
  "library.membersMayAdd": true,
  /** At import, ask the `extract` model what kind of book and sections these are, where one is bound (LIB-22). */
  "library.aiCheck": true,
  /** Upload size limit in bytes set by an admin; 0 means the configured `library.maxUploadBytes` (SRV-41). */
  "library.uploadLimitBytes": 0,
  /** Per-user storage quota for private books in bytes; 0 means no quota (SRV-41). */
  "library.privateQuotaBytes": 0,
  /** Warn admins when free disk space falls below this many bytes (SRV-40). */
  "storage.freeSpaceWarningBytes": 2_147_483_648,
  /** The admin activity log (SRV-39a); when off, reading sessions are still kept for the reader but never logged. */
  "activity.logEnabled": true,
  /** The Project Gutenberg importer is enabled (LIB-53, SRV-45). Importers are off until an admin turns one on. */
  "importers.gutenberg.enabled": false,
  /** Importer jobs confirm themselves when the preflight is confident and has no warnings (LIB-26). */
  "importers.autoConfirm": false,
  /** Crisis resources shown with the safe response (S4, CONV-37, SRV-45): plain text, empty for none. */
  "safety.crisisResources": "",
  /** Voices may add labelled outside knowledge (G3, CONV-41, SRV-45). Off until an admin allows it. */
  "conversation.outsideKnowledge": false,
  /**
   * The book voice may add labelled outside knowledge in Steelman and Challenge answers, where the strongest
   * case may need an argument the text does not make (philosophy-and-essays, PD-4). Never in an author's voice.
   */
  "conversation.outsideInArguments": true,
  /**
   * "Explain this" may say what a word meant or what an allusion refers to (CONV-47). On, because that is what
   * a reader asks it for; marked as from outside the book like any other.
   */
  "conversation.outsideInExplanations": true,
} as const;

export type SettingKey = keyof typeof settingDefaults;
export type SettingValue<K extends SettingKey> = (typeof settingDefaults)[K] extends number
  ? number
  : (typeof settingDefaults)[K] extends boolean
    ? boolean
    : string;

export class Settings {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  get<K extends SettingKey>(key: K): SettingValue<K> {
    const row = this.db.prepare(`SELECT value FROM instance_settings WHERE key = ?`).get(key) as
      { value: string } | undefined;
    return (row ? JSON.parse(row.value) : settingDefaults[key]) as SettingValue<K>;
  }

  set<K extends SettingKey>(key: K, value: SettingValue<K>, updatedBy: string | null = null): void {
    this.db
      .prepare(
        `INSERT INTO instance_settings (key, value, revision, updated_by, updated_at) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, revision = revision + 1,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), updatedBy, this.clock.now().toISOString());
  }
}

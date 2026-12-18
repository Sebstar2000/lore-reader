// SPDX-License-Identifier: AGPL-3.0-only
// Reasoning tokens on call records (AI-24): a thinking model's hidden reasoning is billed as output but
// never shown, so the record keeps it apart to explain a short answer that still cost its full output.
import type { Migration } from "../migrations.ts";

export const m0013: Migration = {
  version: 13,
  name: "call-reasoning",
  up(db) {
    db.exec(`ALTER TABLE call_records ADD COLUMN reasoning_tokens INTEGER`);
  },
};

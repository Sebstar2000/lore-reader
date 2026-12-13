// SPDX-License-Identifier: AGPL-3.0-only
// Placeholder for migration 4, which M05 (metadata and library) owns. M10 was built in parallel and
// takes number 5; this empty step keeps the list dense on this branch only. When the two branches meet,
// M05's real 0004 replaces this file. Never ship this placeholder in a release.
import type { Migration } from "../migrations.ts";

export const m0004: Migration = {
  version: 4,
  name: "reserved-m05",
  up() {},
};

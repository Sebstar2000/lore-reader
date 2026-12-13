// SPDX-License-Identifier: AGPL-3.0-only
// Every migration, in order. Append only: never edit or reorder a released migration.
import type { Migration } from "../migrations.ts";
import { m0001 } from "./0001-instance.ts";

export const migrations: readonly Migration[] = [m0001];

// SPDX-License-Identifier: AGPL-3.0-only
// The built-in knowledge facet modules (D23). Release 1 has two: fiction's `narrative` (M16) and
// philosophy's `ideas` (M21). Each is a plain module registered with the ingestion framework; a book's
// profile enables them, and area code reads them only through the registry (PHIL-1, FIC-1).
import type { FacetModule } from "../ingestion/registry.ts";
import { ideas } from "./ideas.ts";
import { narrative } from "./narrative.ts";

export const builtinFacets: readonly FacetModule[] = [narrative, ideas];

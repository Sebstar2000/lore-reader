// SPDX-License-Identifier: AGPL-3.0-only
// The built-in knowledge facet modules (D23). Release 1 has two: fiction's `narrative` (M16) and
// philosophy's `ideas` (M21). Each registers here; area code reads them only through the registry.
import type { FacetModule } from "../ingestion/registry.ts";
import { narrative } from "./narrative.ts";

export const builtinFacets: readonly FacetModule[] = [narrative];

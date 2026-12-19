// SPDX-License-Identifier: AGPL-3.0-only
// The knowledge facets Release 1 ships (D23): each a plain module registered with the ingestion
// framework. A book's profile enables them; area code never names them (PHIL-1, FIC-1).
import type { FacetModule } from "../ingestion/registry.ts";
import { ideas } from "./ideas.ts";

export const releaseFacets: readonly FacetModule[] = [ideas];

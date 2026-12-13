// SPDX-License-Identifier: AGPL-3.0-only
// Ratchet for structural checks (QA-44): known debt is listed and visible,
// new violations fail, and a list entry that no longer matches a violation fails.
import type { Finding } from "./lib.ts";

export interface DebtEntry {
  key: string;
  reason: string;
}

export interface KeyedFinding extends Finding {
  /** Stable identity of the violation, matched against the debt list. */
  key: string;
}

export function applyRatchet(check: string, found: KeyedFinding[], debt: DebtEntry[]): Finding[] {
  const known = new Set(debt.map((d) => d.key));
  const seen = new Set(found.map((f) => f.key));
  const out: Finding[] = found.filter((f) => !known.has(f.key));
  for (const d of debt) {
    if (!seen.has(d.key)) {
      out.push({
        check,
        where: "known-debt",
        message: `stale entry "${d.key}" no longer matches a violation; remove it from the list`,
      });
    }
  }
  return out;
}

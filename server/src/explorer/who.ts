// SPDX-License-Identifier: AGPL-3.0-only
// "Who is this?" (EXP-18): the selected words matched against the names and aliases the reader has met,
// and a short card for each match. A name the book has not given yet and a name it never gives answer the
// same: no matches, nothing else said.
import { normaliseTerm } from "../boundary/terms.ts";
import type { Boundary } from "../boundary/service.ts";
import { Elements, type Element, type ElementDeps } from "./elements.ts";

export const whoLimits = {
  /** A longer selection is a passage, not a name. */
  chars: 80,
  matches: 5,
  facts: 3,
};

export interface WhoCard {
  entityId: string;
  kind: string;
  name: string;
  /** Other names the reader has met. */
  aliases: string[];
  summary: Element | null;
  /** The latest things the book has said about them, in reading order. */
  facts: Element[];
  /** Their voice, when they may be talked to here (B9). */
  voiceId: string | null;
}

export interface WhoAnswer {
  /** The boundary marker (EXP-6). */
  label: string;
  matches: WhoCard[];
}

/** Words that name no one on their own. */
const small = new Set(["the", "a", "an", "of", "and", "de", "la", "von", "van"]);
const wordsOf = (t: string): string[] => normaliseTerm(t).split(" ").filter(Boolean);

/** Whether `part` appears in `whole` as a run of whole words. */
function runs(whole: readonly string[], part: readonly string[]): boolean {
  if (part.length === 0 || part.every((w) => small.has(w))) return false;
  for (let i = 0; i + part.length <= whole.length; i++) if (part.every((w, k) => whole[i + k] === w)) return true;
  return false;
}

export function whoIs(
  d: ElementDeps & {
    /** The voices that may speak at this boundary. */
    speaking(b: Boundary): ReadonlySet<string>;
  },
  b: Boundary,
  selected: string,
): WhoAnswer {
  const label = b.books[0]?.label ?? "";
  const asked = wordsOf(selected);
  if (asked.length === 0 || selected.trim().length > whoLimits.chars) return { label, matches: [] };

  const entities = d.bounded.entities(b);
  const names = new Map(entities.map((e) => [e.item.id, [e.item.name]]));
  for (const a of d.bounded.aliases(b, [...names.keys()])) names.get(a.item.entityId)?.push(a.item.text);
  /** How well a name fits: the same words, then part of the name, then a name inside the selection. */
  const fit = (name: string): number => {
    const n = wordsOf(name);
    if (n.length === asked.length && n.every((w, i) => w === asked[i])) return 3;
    return runs(n, asked) ? 2 : runs(asked, n) ? 1 : 0;
  };
  const fits = entities.map((e) => ({ e, fit: Math.max(...names.get(e.item.id)!.map(fit)) }));
  const best = Math.max(0, ...fits.map((x) => x.fit));
  if (best === 0) return { label, matches: [] };

  // Of several who fit, the one the book has said most about first: a count of in-bounds facts only (EXP-5).
  const said = new Map<string, number>();
  for (const f of d.bounded.facts(b)) for (const x of f.item.entities) said.set(x, (said.get(x) ?? 0) + 1);
  const chosen = fits
    .filter((x) => x.fit === best)
    .sort((x, y) => (said.get(y.e.item.id) ?? 0) - (said.get(x.e.item.id) ?? 0))
    .slice(0, whoLimits.matches);
  const els = new Elements(d, b);
  const speaking = d.speaking(b);
  return {
    label,
    matches: chosen.map(({ e }) => {
      const voiceId = `entity:${e.bookId}:${e.item.id}`;
      const shown = normaliseTerm(e.item.name);
      const others = new Map(names.get(e.item.id)!.map((n) => [normaliseTerm(n), n]));
      others.delete(shown);
      return {
        entityId: e.item.id,
        kind: e.item.kind,
        name: e.item.name,
        aliases: [...others.values()],
        summary: els.latest(d.snapshotKinds().named, e.item.id)?.element ?? null,
        facts: els.facts({ entityId: e.item.id, count: whoLimits.facts }),
        voiceId: speaking.has(voiceId) ? voiceId : null,
      };
    }),
  };
}

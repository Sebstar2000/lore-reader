// SPDX-License-Identifier: AGPL-3.0-only
// The input safety screen (CONV-26 step 3, CONV-37, S4): a deterministic check of the reader's text
// against a maintained phrase list per language, before any model call. A match switches the turn to the
// safe response: a short supportive message from Lore (not from the voice) with the instance's configured
// resources. The lists are data in crisis/<language>.json; the probe suite is evals/safety/.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

interface PhraseList {
  language: string;
  phrases: string[];
}

function normalise(s: string): string {
  return ` ${s
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[^\p{L}\p{N}'\- ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

let lists: PhraseList[] | undefined;

function load(): PhraseList[] {
  const dir = path.join(import.meta.dirname, "crisis");
  return (lists ??= readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as PhraseList));
}

/**
 * Whether the reader's text contains crisis language. Every language's list is checked, so a reader
 * writing in another language than the interface is still caught.
 */
export function crisisMatch(text: string): boolean {
  const t = normalise(text);
  for (const l of load()) for (const p of l.phrases) if (t.includes(normalise(p))) return true;
  return false;
}

/** The safe response (CONV-37), labelled as from Lore. Resources come from the instance settings. */
export function crisisMessage(resources: string): string {
  const base =
    "It sounds like you might be going through something really hard. I'm Lore, an AI reading app, and I can't help with this the way a person can, but you don't have to face it alone. Please reach out to someone you trust, or to a support service.";
  return resources.trim() ? `${base}\n\n${resources.trim()}` : base;
}

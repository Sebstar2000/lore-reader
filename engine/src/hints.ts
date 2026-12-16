// SPDX-License-Identifier: MPL-2.0
// The rendering-hint vocabulary (§6.6). Facets choose hints from this table; the book's resolved facet set
// yields one hint set, passed to `open`. Rendering reads hints, never profile or genre names (ENG-14).
import type { RenderingHints } from "./types.ts";

export type ResolvedHints = Required<RenderingHints>;

export const DEFAULT_HINTS: ResolvedHints = {
  "verse.lineNumbers": "off",
  "verse.preserveIndent": true,
  "verse.keepStanzas": 8,
  "script.layout": "auto",
  "script.stageStyle": "italic",
  "units.startOnNewPage": false,
  "units.titleInRunningHead": false,
  "notes.style": "popover",
};

type Check = (v: unknown) => boolean;
const positiveInt: Check = (v) => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 1000;
const bool: Check = (v) => typeof v === "boolean";
const oneOf =
  (...xs: unknown[]): Check =>
  (v) =>
    xs.includes(v);

const CHECKS: Record<keyof ResolvedHints, Check> = {
  "verse.lineNumbers": (v) => v === "off" || positiveInt(v),
  "verse.preserveIndent": bool,
  "verse.keepStanzas": positiveInt,
  "script.layout": oneOf("stacked", "hanging", "auto"),
  "script.stageStyle": oneOf("italic", "bracketed"),
  "units.startOnNewPage": bool,
  "units.titleInRunningHead": bool,
  "notes.style": oneOf("popover", "jump"),
};

/** Resolves a hint set over the defaults. Unknown hints and invalid values are ignored with a warning. */
export function resolveHints(
  hints: Record<string, unknown> | undefined,
  warn: (message: string) => void,
): ResolvedHints {
  const out: Record<string, unknown> = { ...DEFAULT_HINTS };
  for (const [name, value] of Object.entries(hints ?? {})) {
    const check = CHECKS[name as keyof ResolvedHints] as Check | undefined;
    if (!check) warn(`Unknown rendering hint "${name}" ignored.`);
    else if (!check(value)) warn(`Invalid value for rendering hint "${name}" ignored.`);
    else out[name] = value;
  }
  return out as ResolvedHints;
}
